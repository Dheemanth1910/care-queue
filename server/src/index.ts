import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'http';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { WebSocket, WebSocketServer, RawData } from 'ws';

const PORT = 3001;
const MONGO_URI = process.env.MONGO_URI;
if (!MONGO_URI) throw new Error('MONGO_URI is required in server/.env');
const AVERAGE_SESSION_MINUTES = 20;

const patientSchema = new mongoose.Schema({ patientNumber: { type: String, unique: true }, name: String });
const doctorSchema = new mongoose.Schema({ doctorId: { type: String, unique: true }, name: String });
const queueSchema = new mongoose.Schema({ patientNumber: String, socketId: String, joinedAt: { type: Date, default: Date.now }, status: { type: String, default: 'waiting' } });
const sessionSchema = new mongoose.Schema({ patientNumber: String, doctorId: String, startedAt: Date, endedAt: Date, active: { type: Boolean, default: true } });
const messageSchema = new mongoose.Schema({ sessionId: mongoose.Schema.Types.ObjectId, sender: String, text: String, sentAt: { type: Date, default: Date.now } });
const Patient = mongoose.model('Patient', patientSchema);
const Doctor = mongoose.model('Doctor', doctorSchema);
const QueueEntry = mongoose.model('QueueEntry', queueSchema);
const Session = mongoose.model('Session', sessionSchema);
const Message = mongoose.model('Message', messageSchema);

const app = express();
app.use(cors({ origin: 'http://localhost:4000' }));
app.use(express.json());
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
type SocketRole = 'patient' | 'doctor';
interface LegacySocket extends WebSocket {
  role?: SocketRole;
  patientNumber?: string;
  doctorId?: string;
  socketId?: string;
  sessionId?: string;
}
type ClientMessage = { type: string; [key: string]: any };
const clients = new Map<string, LegacySocket>();
const doctorSockets = new Map<string, LegacySocket>();
const patientSockets = new Map<string, LegacySocket>();

function log(event: string, details: Record<string, unknown> = {}) { console.log(`[${new Date().toISOString()}] ${event}`, details); }
async function activeDoctors() { return doctorSockets.size; }
async function waitingEntries() { return QueueEntry.find({ status: 'waiting' }).sort({ joinedAt: 1 }); }
async function broadcastQueue() {
  const entries = await waitingEntries();
  const doctors = Math.max(1, await activeDoctors());
  for (const entry of entries) {
    const ws = patientSockets.get(entry.socketId || '');
    if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'queue:update', position: entries.findIndex(e => String(e._id) === String(entry._id)) + 1, estimatedWaitMinutes: Math.ceil((entries.findIndex(e => String(e._id) === String(entry._id)) * AVERAGE_SESSION_MINUTES) / doctors) }));
  }
}
async function admitNext(doctorId: string) {
  const doctorSocket = doctorSockets.get(doctorId);
  if (!doctorSocket || doctorSocket.readyState !== 1) return;
  const existing = await Session.findOne({ doctorId, active: true });
  if (existing) return;
  const next = await QueueEntry.findOneAndUpdate({ status: 'waiting' }, { status: 'admitted' }, { sort: { joinedAt: 1 }, new: true });
  if (!next) return;
  const session = await Session.create({ patientNumber: next.patientNumber, doctorId, startedAt: new Date() });
  log('admission', { doctorId, patientNumber: next.patientNumber, sessionId: session.id });
  doctorSocket.send(JSON.stringify({ type: 'session:admitted', session: { id: session.id, patientNumber: next.patientNumber, doctorId } }));
  const patientSocket = patientSockets.get(next.socketId || '');
  if (patientSocket?.readyState === 1) patientSocket.send(JSON.stringify({ type: 'session:admitted', session: { id: session.id, patientNumber: next.patientNumber, doctorId } }));
  await broadcastQueue();
}
async function endSession(doctorId: string, sessionId: string) {
  const session = await Session.findOneAndUpdate({ _id: sessionId, doctorId, active: true }, { active: false, endedAt: new Date() }, { new: true });
  if (!session) return;
  log('session end', { doctorId, sessionId });
  const socket = doctorSockets.get(doctorId);
  socket?.send(JSON.stringify({ type: 'session:ended', sessionId }));
  await admitNext(doctorId);
}

app.get('/api/v1/doctors', async (_req, res) => res.json(await Doctor.find().sort({ doctorId: 1 })));
app.get('/api/v1/patients/:patientNumber', async (req, res) => res.json(await Patient.findOne({ patientNumber: req.params.patientNumber })));
app.get('/api/v1/queue/status', async (_req, res) => res.json({ entries: await waitingEntries(), averageSessionMinutes: AVERAGE_SESSION_MINUTES, activeDoctors: await activeDoctors() }));
app.get(['/api/v1/queue/getPatient/', '/api/v1//queue/getPatient/'], async (req, res) => {
  const entry = await QueueEntry.findOne({ status: 'waiting' }).sort({ joinedAt: 1 });
  if (!entry) return res.json(null);
  res.json({ ...entry.toObject(), doctorId: req.query.doctorId || null });
});
app.get('/api/v1/sessions/:sessionId/messages', async (req, res) => res.json(await Message.find({ sessionId: req.params.sessionId }).sort({ sentAt: 1 })));

wss.on('connection', (ws: LegacySocket) => {
  const socketId = randomUUID();
  clients.set(socketId, ws);
  ws.on('message', async (raw: RawData) => {
    try {
      const msg: ClientMessage = JSON.parse(raw.toString());
      if (msg.type === 'patient:join') {
        ws.role = 'patient'; ws.patientNumber = msg.patientNumber; ws.socketId = socketId; patientSockets.set(socketId, ws);
        await QueueEntry.create({ patientNumber: msg.patientNumber, socketId });
        log('join', { patientNumber: msg.patientNumber, socketId }); await broadcastQueue();
      } else if (msg.type === 'doctor:join') { ws.role = 'doctor'; ws.doctorId = msg.doctorId; doctorSockets.set(msg.doctorId, ws); await admitNext(msg.doctorId); }
      else if (msg.type === 'doctor:end') await endSession(ws.doctorId || '', msg.sessionId);
      else if (msg.type === 'chat:send') {
        const saved = await Message.create({ sessionId: msg.sessionId, sender: msg.sender, text: msg.text });
        for (const peer of clients.values()) if (peer.sessionId === msg.sessionId && peer.readyState === 1) peer.send(JSON.stringify({ type: 'chat:message', message: saved }));
      } else if (msg.type === 'session:watch') { ws.sessionId = msg.sessionId; }
    } catch (error) { ws.send(JSON.stringify({ type: 'error', message: error instanceof Error ? error.message : 'Unknown error' })); }
  });
  ws.on('close', async () => {
    clients.delete(socketId); patientSockets.delete(socketId);
    if (ws.role === 'patient') { await QueueEntry.deleteMany({ socketId, status: 'waiting' }); log('disconnect', { patientNumber: ws.patientNumber, socketId }); await broadcastQueue(); }
    if (ws.role === 'doctor' && ws.doctorId && doctorSockets.get(ws.doctorId) === ws) doctorSockets.delete(ws.doctorId);
  });
});

await mongoose.connect(MONGO_URI);
// Deliberate legacy behavior: a process restart discards the active waiting line.
await QueueEntry.deleteMany({ status: { $in: ['waiting', 'admitted'] } });
await Session.updateMany({ active: true }, { active: false, endedAt: new Date() });
const seed = async () => {
  if (await Doctor.countDocuments() === 0) await Doctor.insertMany(Array.from({ length: 50 }, (_, i) => ({ doctorId: `DOC-${String(i + 1).padStart(3, '0')}`, name: `Doctor ${i + 1}` })));
  if (await Patient.countDocuments() === 0) await Patient.insertMany(Array.from({ length: 200 }, (_, i) => ({ patientNumber: `PAT-${String(i + 1).padStart(3, '0')}`, name: `Patient ${i + 1}` })));
};
await seed();
server.listen(PORT, () => log('server started', { port: PORT }));

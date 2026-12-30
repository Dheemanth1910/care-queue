import React, { FormEvent, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const API = 'http://localhost:3001';
type Mode = 'patient' | 'doctor';
type Doctor = { doctorId: string; name: string };
type QueueStatus = { position: number; estimatedWaitMinutes: number };
type Session = { id: string; patientNumber: string; doctorId: string };
type ChatMessage = { sender: string; text: string };
type ServerMessage =
  | { type: 'queue:update'; position: number; estimatedWaitMinutes: number }
  | { type: 'session:admitted'; session: Session }
  | { type: 'session:ended'; sessionId: string }
  | { type: 'chat:message'; message: ChatMessage };
function App() {
  const [mode, setMode] = useState<Mode>('patient'); const [patientNumber, setPatientNumber] = useState('PAT-001'); const [doctors, setDoctors] = useState<Doctor[]>([]); const [doctorId, setDoctorId] = useState(''); const [queue, setQueue] = useState<QueueStatus | null>(null); const [session, setSession] = useState<Session | null>(null); const [messages, setMessages] = useState<ChatMessage[]>([]); const [text, setText] = useState(''); const socket = useRef<WebSocket>(null!);
  useEffect(() => { fetch(`${API}/api/v1/doctors`).then(r => r.json()).then((d: Doctor[]) => { setDoctors(d); setDoctorId(d[0]?.doctorId || ''); }); }, []);
  const connect = (payload: object) => { const connection = new WebSocket('ws://localhost:3001/ws'); socket.current = connection; connection.onopen = () => connection.send(JSON.stringify(payload)); connection.onmessage = e => { const m = JSON.parse(e.data) as ServerMessage; if (m.type === 'queue:update') setQueue(m); if (m.type === 'session:admitted') { setSession(m.session); connection.send(JSON.stringify({ type: 'session:watch', sessionId: m.session.id })); fetch(`${API}/api/v1/sessions/${m.session.id}/messages`).then(r => r.json()).then(setMessages); } if (m.type === 'session:ended') { setSession(null); setMessages([]); } if (m.type === 'chat:message') setMessages(x => [...x, m.message]); }; };
  const joinPatient = () => connect({ type: 'patient:join', patientNumber });
  const joinDoctor = () => connect({ type: 'doctor:join', doctorId });
  const send = (e: FormEvent) => { e.preventDefault(); if (!text || !session) return; socket.current?.send(JSON.stringify({ type: 'chat:send', sessionId: session.id, sender: mode, text })); setText(''); };
  return <main><header><h1>Legacy Doctor Waiting Room</h1><p>Training system · intentionally unreliable</p></header><nav><button onClick={() => setMode('patient')}>Patient</button><button onClick={() => setMode('doctor')}>Doctor</button></nav>{!session && mode === 'patient' && <section className="card"><h2>Join the line</h2><input value={patientNumber} onChange={e => setPatientNumber(e.target.value)} placeholder="Patient number"/><button onClick={joinPatient}>Join waiting room</button>{queue && <div className="status"><b>Position: {queue.position}</b><span>Estimated wait: {queue.estimatedWaitMinutes} minutes</span></div>}</section>}{!session && mode === 'doctor' && <section className="card"><h2>Doctor station</h2><select value={doctorId} onChange={e => setDoctorId(e.target.value)}>{doctors.map(d => <option key={d.doctorId} value={d.doctorId}>{d.name} ({d.doctorId})</option>)}</select><button onClick={joinDoctor}>Open station</button><p className="muted">The line is hidden from doctors.</p></section>}{session && <section className="card"><h2>Current session</h2><p>{mode === 'doctor' ? `Patient: ${session.patientNumber}` : `Doctor: ${session.doctorId}`}</p>{mode === 'doctor' && <button className="danger" onClick={() => socket.current.send(JSON.stringify({ type: 'doctor:end', sessionId: session.id }))}>End session</button>}<div className="chat">{messages.map((m, i) => <p key={i}><b>{m.sender}:</b> {m.text}</p>)}</div><form onSubmit={send}><input value={text} onChange={e => setText(e.target.value)} placeholder="Type a message"/><button>Send</button></form></section>}</main>;
}
createRoot(document.getElementById('root')!).render(<App />);

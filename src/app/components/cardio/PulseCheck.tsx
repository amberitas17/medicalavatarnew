import { CameraPulse } from './CameraPulse';
import { useEffect, useState } from 'react';
import { restingPulseAlert } from '../../../services/cardioIntelligence';

const button = {
  background: '#22417a', color: 'white', padding: '12px 16px', borderRadius: 12,
  fontWeight: 700, cursor: 'pointer', touchAction: 'manipulation',
} as const;

interface Props {
  age: number;
  saving: boolean;
  onCameraSave: (bpm: number) => Promise<boolean>;
  onSave: (bpm: number) => Promise<boolean>;
}

export function PulseCheck({ age, saving, onSave, onCameraSave }: Props) {
  const [camera, setCamera] = useState(false);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [seconds, setSeconds] = useState(60);
  const [beats, setBeats] = useState(0);
  const [interrupted, setInterrupted] = useState(false);
  const done = seconds === 0;
  const alert = done && restingPulseAlert(beats, age);

  function reset() {
    setDeadline(null);
    setSeconds(60);
    setBeats(0);
    setInterrupted(false);
  }

  useEffect(() => {
    if (deadline === null || done) return;
    const timer = window.setInterval(() => {
      setSeconds(Math.max(0, Math.ceil((deadline - performance.now()) / 1000)));
    }, 200);
    function cancelIfHidden() {
      if (document.hidden) {
        reset();
        setInterrupted(true);
      }
    }
    document.addEventListener('visibilitychange', cancelIfHidden);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', cancelIfHidden);
    };
  }, [deadline, done]);

  return (
    <section aria-label="Manual pulse check" style={{ marginTop: 18, color: '#dbeafe', fontSize: 14, lineHeight: 1.5 }}>
      {camera ? (
        <CameraPulse age={age} saving={saving} onSave={onCameraSave} close={() => setCamera(false)} />
      ) : deadline === null ? <>
        <p style={{ marginBottom: 10 }}>Sit quietly, then lightly cover the rear lens while the signal calibrates, then for 30 seconds. The flashlight may turn on. Frames stay on your phone.</p>
        <button style={{ ...button, background: '#036b75', width: '100%' }} onClick={() => setCamera(true)}>
          Measure with Camera · Beta
        </button>
        {interrupted && <p role="status">Check interrupted. Start again and keep this screen open.</p>}
        <p style={{ marginBottom: 10 }}>Prefer a manual check? Place two fingers on your inner wrist. Once you feel your pulse, start and tap once per beat for a full minute.</p>
        <button style={button} onClick={() => setDeadline(performance.now() + 60000)}>Manual check · 60 seconds</button>
      </> : <>
        {done ? <>
          <strong role="status">{beats ? `Manual count · ${beats} bpm` : 'No taps recorded. Try again.'}</strong>
          {alert && <p role="alert" style={{ color: '#fecaca' }}>{alert.title}. {alert.message}</p>}
          {beats > 0 && <p>Missed a beat or tapped twice? Repeat before saving.</p>}
          {beats > 0 && <button style={button} disabled={saving} onClick={async () => {
            if (await onSave(beats)) reset();
          }}>{saving ? 'Saving…' : 'Save resting pulse'}</button>}
        </> : <>
          <p role="timer">{seconds} seconds left · {beats} taps</p>
          <button style={{ ...button, background: '#b91c39', width: '100%', minHeight: 76 }}
            onKeyDown={e => { if (e.repeat) e.preventDefault(); }}
            onClick={() => {
              if (performance.now() < deadline) setBeats(count => count + 1);
            }}>Tap each heartbeat</button>
        </>}
        <button disabled={saving} style={{ ...button, background: 'transparent' }} onClick={reset}>
          {done ? 'Discard' : 'Cancel'}
        </button>
      </>}
    </section>
  );
}

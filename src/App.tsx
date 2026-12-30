import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface M0ClipInfo {
  urls: string[];
  names: string[];
  dcimFound: boolean;
}

export default function App() {
  const videoARef = useRef<HTMLVideoElement | null>(null);
  const videoBRef = useRef<HTMLVideoElement | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B">("A");
  const [status, setStatus] = useState<string>("Initializing Milestone 0 HEVC gate...");
  const [metrics, setMetrics] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const info = await invoke<M0ClipInfo>("get_m0_clips");
        if (cancelled) return;
        if (!info.dcimFound || info.urls.length < 2) {
          setError("Need at least 2 MP4 clips in D:\\DCIM\\200video\\front\\");
          return;
        }
        const a = videoARef.current;
        const b = videoBRef.current;
        if (!a || !b) return;

        const result: Record<string, unknown> = {
          clipA: info.names[0],
          clipB: info.names[1],
          a: {},
          b: {},
          handoffMs: null,
          errors: [] as string[],
        };
        let reported = false;
        const finish = (err?: string) => {
          if (reported) return;
          reported = true;
          if (err) (result.errors as string[]).push(err);
          invoke("report_m0_result", { payload: JSON.stringify(result) }).catch(() => {});
        };
        const timer = window.setTimeout(() => finish("timeout_20s"), 20000);

        setStatus(`Loading ${info.names[0]} -> ${info.names[1]}`);
        a.src = info.urls[0];
        b.src = info.urls[1];
        b.preload = "auto";
        b.load();

        let handoffStarted = 0;

        a.onloadedmetadata = () => {
          a.currentTime = Math.max(0, (a.duration || 60) - 3);
          a.play().catch((e) => {
            const msg = `play(A) failed: ${String(e)}`;
            setError(msg);
            finish(msg);
          });
        };

        a.onplaying = () => {
          result.a = {
            videoWidth: a.videoWidth,
            videoHeight: a.videoHeight,
            readyState: a.readyState,
            duration: a.duration,
          };
          setMetrics(
            `A: ${a.videoWidth}x${a.videoHeight}, readyState=${a.readyState}, dur=${a.duration.toFixed(2)}s`
          );
          console.log(
            `[M0-HEVC] PLAYING A: ${a.videoWidth}x${a.videoHeight} readyState=${a.readyState}`
          );
        };

        a.onerror = () => {
          const msg = `Video A error code=${a.error?.code} msg=${a.error?.message}`;
          setError(msg);
          console.error(`[M0-HEVC] ERROR ${msg}`);
          window.clearTimeout(timer);
          finish(msg);
        };

        a.onended = () => {
          handoffStarted = performance.now();
          setActiveSlot("B");
          b.play()
            .then(() => {
              const gapMs = Number((performance.now() - handoffStarted).toFixed(1));
              result.handoffMs = gapMs;
              result.b = {
                videoWidth: b.videoWidth,
                videoHeight: b.videoHeight,
                readyState: b.readyState,
                duration: b.duration,
              };
              setStatus(`Handoff A->B complete in ${gapMs} ms`);
              setMetrics(
                `B: ${b.videoWidth}x${b.videoHeight}, readyState=${b.readyState}, handoff=${gapMs}ms`
              );
              console.log(
                `[M0-HEVC] HANDOFF A->B gap=${gapMs}ms B=${b.videoWidth}x${b.videoHeight} readyState=${b.readyState}`
              );
              window.clearTimeout(timer);
              window.setTimeout(() => finish(), 300);
            })
            .catch((e) => {
              const msg = `play(B) failed: ${String(e)}`;
              setError(msg);
              window.clearTimeout(timer);
              finish(msg);
            });
        };

        b.onerror = () => {
          const msg = `Video B error code=${b.error?.code} msg=${b.error?.message}`;
          setError(msg);
          console.error(`[M0-HEVC] ERROR ${msg}`);
          window.clearTimeout(timer);
          finish(msg);
        };
      } catch (e) {
        setError(String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="flex h-screen flex-col bg-slate-950 p-4 text-slate-100">
      <div className="mb-3 flex items-center justify-between">
        <h1 className="text-lg font-semibold">DDPAI Drive World — Milestone 0 HEVC Gate</h1>
        <span className="rounded bg-slate-800 px-3 py-1 font-mono text-xs">{status}</span>
      </div>
      {error && (
        <div className="mb-3 rounded border border-red-500/40 bg-red-950/60 p-2 font-mono text-xs text-red-200">
          {error}
        </div>
      )}
      <div className="relative flex-1 overflow-hidden rounded-lg bg-black">
        <video
          ref={videoARef}
          muted
          playsInline
          className={`absolute inset-0 h-full w-full object-contain ${
            activeSlot === "A" ? "opacity-100" : "opacity-0"
          }`}
        />
        <video
          ref={videoBRef}
          muted
          playsInline
          className={`absolute inset-0 h-full w-full object-contain ${
            activeSlot === "B" ? "opacity-100" : "opacity-0"
          }`}
        />
      </div>
      <div className="mt-2 font-mono text-xs text-emerald-300">{metrics}</div>
    </div>
  );
}

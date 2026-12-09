"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import SpeakerToggle from "@/components/SpeakerToggle";
import { INGREDIENTS, ingredientById } from "@/lib/ingredients";
import {
  DIFFICULTIES,
  INTER_TRIAL_GAP_MS,
  TRIALS_PER_SESSION,
  parseModeParam,
} from "@/lib/difficulty";
import { generateSequence } from "@/lib/sequence";
import {
  computeAccuracy,
  computeBrainScore,
  computePoints,
  countMatchesCaught,
  resolveTrial,
} from "@/lib/scoring";
import { ADAPTIVE_WINDOW, applyAdaptiveStep } from "@/lib/adaptive";
import { isHigherMode, isModeUnlocked } from "@/lib/progression";
import { saveSession, storageAvailable } from "@/lib/db";
import { playSfx, speak } from "@/lib/audio";
import { useLastSession, useSettings } from "@/lib/store";
import { uuid } from "@/lib/utils";
import type {
  AdaptiveAdjustment,
  DifficultyMode,
  Ingredient,
  SequenceItem,
  Session,
  Trial,
} from "@/lib/types";

type Phase = "starting" | "showing" | "gap" | "finished";

/** Entrance animation length (.card-pop in globals.css). The reaction
 *  clock must start when the card is actually readable, not when the
 *  trial state flips (QA #11) — under reduced-motion the CSS animation
 *  collapses to ~0ms, so the offset is 0 there. */
const CARD_POP_MS = 160;

interface Feedback {
  id: number;
  kind: "good" | "soft";
  text: string;
  points: number;
}

export default function GameScreen() {
  const router = useRouter();
  const params = useSearchParams();

  const raw = params.get("mode");
  // Missing param plays Easy; an unrecognised value sends the player home
  // instead of silently reinterpreting it (QA B-5).
  const parsed = parseModeParam(raw);
  const mode: DifficultyMode = parsed ?? "easy";
  const config = DIFFICULTIES[mode];

  const [card, setCard] = useState<Ingredient | null>(null);
  const [trialIndex, setTrialIndex] = useState(0);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [paused, setPaused] = useState(false);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [storageDown, setStorageDown] = useState(false);

  // Show a calm banner up front if this browser cannot save sessions
  // (QA #9), instead of letting the player finish a round that vanishes.
  useEffect(() => {
    let cancelled = false;
    void storageAvailable().then((ok) => {
      if (!cancelled && !ok) setStorageDown(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Tap-to-continue after the tab was hidden (QA B-3) and the quit dialog
  // (QA B-7) both freeze the loop behind an overlay.
  const pausedRef = useRef(false);
  const hiddenAtRef = useRef<number | null>(null);
  const pausedTotalRef = useRef(0);
  const confirmQuitRef = useRef(false);
  const feedbackTimersRef = useRef<number[]>([]);
  const resumeRef = useRef<() => void>(() => {});

  const setLastSession = useLastSession((s) => s.setLastSession);

  const startedRef = useRef(false);
  const seqRef = useRef<SequenceItem[]>([]);
  const trialsRef = useRef<Trial[]>([]);
  const reactionRef = useRef<(number | null)[]>([]);
  const adjustmentsRef = useRef<AdaptiveAdjustment[]>([]);
  const durationRef = useRef(config.displayDurationMs);
  const indexRef = useRef(0);
  const answeredRef = useRef(false);
  const shownAtRef = useRef(0);
  const timersRef = useRef<number[]>([]);
  const phaseRef = useRef<Phase>("starting");
  const sessionStartRef = useRef(Date.now());
  const feedbackIdRef = useRef(0);

  // Overlay accessibility: while the quit/pause dialog is open, the frozen
  // game behind it becomes inert and focus moves into the dialog (and
  // bounces back to the trigger when it closes).
  const headerRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const actionRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const lastFocusRef = useRef<HTMLElement | null>(null);

  const setPhaseBoth = useCallback((next: Phase) => {
    phaseRef.current = next;
  }, []);

  const handleTap = useCallback(() => {
    if (pausedRef.current || confirmQuitRef.current) return;
    if (phaseRef.current !== "showing" || answeredRef.current) return;
    answeredRef.current = true;

    const index = indexRef.current;
    const reactionTimeMs = Math.max(
      0,
      Math.round(performance.now() - shownAtRef.current)
    );
    reactionRef.current[index] = reactionTimeMs;

    const item = seqRef.current[index];
    const { correct, points } = resolveTrial(item.isMatch, true);
    const voiceEnabled = useSettings.getState().voiceEnabled;

    feedbackIdRef.current += 1;
    setFeedback({
      id: feedbackIdRef.current,
      kind: correct ? "good" : "soft",
      text: correct ? "Nice!" : "Not quite",
      points,
    });

    playSfx(correct ? "correct" : "incorrect", voiceEnabled);
    speak(correct ? "Nice!" : "Not quite", voiceEnabled);

    const feedbackId = feedbackIdRef.current;
    const feedbackTimer = window.setTimeout(() => {
      setFeedback((current) => (current?.id === feedbackId ? null : current));
    }, 600);
    feedbackTimersRef.current.push(feedbackTimer);
  }, []);

  /** Forgiving input: a tap in the lower 40% of the screen counts as MATCH. */
  const handleRootPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const y = event.clientY - rect.top;
      if (y >= rect.height * 0.6) handleTap();
    },
    [handleTap]
  );

  // Run the whole session loop. Everything it needs lives in refs, so the
  // effect runs exactly once.
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    // An unrecognised ?mode= value sends the player home (QA B-5), as does
    // a locked difficulty reached through a hand-typed URL. Settings persist
    // with synchronous localStorage storage, so they are ready here.
    if (
      parsed === null ||
      !isModeUnlocked(mode, useSettings.getState().unlockedMode)
    ) {
      router.replace("/");
      return;
    }

    const timers: number[] = [];
    timersRef.current = timers;

    const pool = INGREDIENTS.slice(0, config.poolSize);
    seqRef.current = generateSequence(TRIALS_PER_SESSION, config.n, pool, 0.3);
    reactionRef.current = new Array(TRIALS_PER_SESSION).fill(null);
    durationRef.current = config.displayDurationMs;
    sessionStartRef.current = Date.now();

    const finishSession = async () => {
      if (phaseRef.current === "finished") return;
      setPhaseBoth("finished");

      const trials = trialsRef.current;
      const accuracy = computeAccuracy(trials);
      const session: Session = {
        id: uuid(),
        startedAt: sessionStartRef.current,
        endedAt: Date.now(),
        mode,
        n: config.n,
        trials,
        brainScore: Math.round(computeBrainScore(accuracy)),
        accuracy,
        displayDurationStartMs: config.displayDurationMs,
        displayDurationEndMs: durationRef.current,
        points: computePoints(trials),
        matchesCaught: countMatchesCaught(trials),
        adjustments: adjustmentsRef.current,
        pausedMs: pausedTotalRef.current,
      };

      setLastSession(session);
      playSfx("complete", useSettings.getState().voiceEnabled);

      const unlockedBefore = useSettings.getState().unlockedMode;
      let newlyUnlocked: DifficultyMode | null = null;

      try {
        await saveSession(session);
      } catch {
        /* Storage failures must not block the summary screen. */
      }

      // Unlock the next difficulty if this round qualified for it.
      try {
        const { getAllSessions } = await import("@/lib/db");
        const all = await getAllSessions();
        useSettings.getState().syncUnlocks(all);
        const unlockedAfter = useSettings.getState().unlockedMode;
        newlyUnlocked = isHigherMode(unlockedBefore, unlockedAfter)
          ? unlockedAfter
          : null;
      } catch {
        /* Unlocking is a progressive enhancement. */
      }

      // The summary screen announces the new unlock exactly once.
      setLastSession(session, newlyUnlocked);

      timers.push(
        window.setTimeout(() => {
          router.push(`/summary?s=${session.id}`);
        }, 650)
      );
    };

    const showTrial = (index: number) => {
      const seq = seqRef.current;
      if (index >= seq.length) {
        void finishSession();
        return;
      }

      indexRef.current = index;
      answeredRef.current = false;
      setTrialIndex(index);

      const item = seq[index];
      setCard(ingredientById(item.cardId) ?? null);
      setPhaseBoth("showing");
      // Reaction clock starts when the entrance animation finishes
      // (QA #11); stored RTs feed the caregiver/clinic PDF report.
      const motionReduced = window.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches;
      shownAtRef.current =
        performance.now() + (motionReduced ? 0 : CARD_POP_MS);

      const duration = durationRef.current;
      timers.push(
        window.setTimeout(() => {
          endTrial(index, duration);
        }, duration)
      );
    };

    const endTrial = (index: number, duration: number) => {
      const item = seqRef.current[index];
      const reactionTimeMs = reactionRef.current[index] ?? null;
      const playerTapped = reactionTimeMs !== null;
      const { correct, outcome, points } = resolveTrial(item.isMatch, playerTapped);

      const trial: Trial = {
        index,
        cardId: item.cardId,
        isMatch: item.isMatch,
        playerTapped,
        correct,
        reactionTimeMs,
        displayDurationMs: duration,
        points,
        outcome,
      };
      trialsRef.current.push(trial);

      setCard(null);
      setPhaseBoth("gap");

      // Adaptive difficulty: after every 5 trials, adjust the display duration.
      if (trialsRef.current.length % ADAPTIVE_WINDOW === 0) {
        const { durationMs, adjustment } = applyAdaptiveStep(
          durationRef.current,
          trialsRef.current
        );
        durationRef.current = durationMs;
        if (adjustment) adjustmentsRef.current.push(adjustment);
      }

      timers.push(
        window.setTimeout(() => {
          showTrial(index + 1);
        }, INTER_TRIAL_GAP_MS)
      );
    };

    // Hidden tabs freeze setTimeout chains, so cards would overlap and the
    // timer would skew (QA B-3). Pausing is the honest answer: stop the
    // loop, ask the player to tap to continue, and restart the current
    // card fresh so no thinking time is stolen.
    const pauseGame = () => {
      if (phaseRef.current === "finished" || pausedRef.current) return;
      pausedRef.current = true;
      setPaused(true);
      setFeedback(null);
      feedbackTimersRef.current.forEach((t) => window.clearTimeout(t));
      feedbackTimersRef.current = [];
      hiddenAtRef.current = Date.now();
      timers.forEach((t) => window.clearTimeout(t));
      timersRef.current = [];
    };

    const gapTimerId = () =>
      window.setTimeout(
        () => showTrial(indexRef.current + 1),
        INTER_TRIAL_GAP_MS
      );

    const resumeGame = () => {
      if (!pausedRef.current) return;
      pausedRef.current = false;
      setPaused(false);
      if (hiddenAtRef.current !== null) {
        pausedTotalRef.current += Date.now() - hiddenAtRef.current;
        hiddenAtRef.current = null;
      }

      const phase = phaseRef.current;
      if (phase === "starting") {
        timers.push(window.setTimeout(() => showTrial(0), 900));
      } else if (phase === "showing") {
        // Re-run the current card from a full display window.
        showTrial(indexRef.current);
      } else if (phase === "gap") {
        timers.push(gapTimerId());
      }
    };
    resumeRef.current = resumeGame;

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") pauseGame();
      // Resuming is deliberately manual — the overlay asks for a tap.
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    speak(`Let's cook. ${config.n} back.`, useSettings.getState().voiceEnabled);

    timers.push(
      window.setTimeout(() => {
        showTrial(0);
      }, 900)
    );

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      timers.forEach((t) => window.clearTimeout(t));
      feedbackTimersRef.current.forEach((t) => window.clearTimeout(t));
      feedbackTimersRef.current = [];
      timersRef.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keyboard support: space or enter = MATCH.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== " " && event.key !== "Enter") return;
      if (event.repeat) return;
      const target = event.target as HTMLElement | null;
      // Buttons handle their own activation; stealing the key would
      // block dialog buttons (Enter activates on keydown).
      if (target && target.tagName === "BUTTON") return;
      event.preventDefault();
      handleTap();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleTap]);

  // Park focus inside the dialog and make the background inert while a
  // modal overlay is up (seniors/SR users otherwise tab to dead buttons).
  const overlayOpen = Boolean(confirmQuit || paused);
  useEffect(() => {
    for (const el of [headerRef.current, mainRef.current, actionRef.current]) {
      if (!el) continue;
      if (overlayOpen) el.setAttribute("inert", "");
      else el.removeAttribute("inert");
    }
    if (overlayOpen) {
      lastFocusRef.current = document.activeElement as HTMLElement | null;
      dialogRef.current?.querySelector<HTMLElement>("button")?.focus();
    } else {
      lastFocusRef.current?.focus();
      lastFocusRef.current = null;
    }
  }, [overlayOpen]);

  // Rising toward 100% as the round completes (QA B-6: the last card now
  // reads 100%, not 96%).
  const progress = Math.min(
    100,
    Math.round(((trialIndex + 1) / TRIALS_PER_SESSION) * 100)
  );

  const openQuitDialog = () => {
    confirmQuitRef.current = true;
    setConfirmQuit(true);
    // The round waits while the player decides (same freeze as QA B-3).
    timersRef.current.forEach((t) => window.clearTimeout(t));
    timersRef.current = [];
    pausedRef.current = true;
    hiddenAtRef.current = Date.now();
    setPaused(true);
  };

  const keepPlaying = () => {
    confirmQuitRef.current = false;
    setConfirmQuit(false);
    resumeRef.current();
  };


  return (
    <div
      className="fixed inset-0 flex select-none flex-col overflow-hidden bg-cream"
      onPointerDown={handleRootPointerDown}
    >
      <header ref={headerRef} className="shrink-0">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-3 px-5 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={openQuitDialog}
              aria-label="Quit round"
              title="Quit round"
              className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl border-2 border-line bg-surface text-ink transition-transform active:scale-95"
            >
              <span aria-hidden="true" className="text-[1.75rem] leading-none">
                ✕
              </span>
            </button>
            <div>
              <p
                data-testid="trial-counter"
                className="text-[1.25rem] font-bold leading-tight text-ink"
              >
                Card {Math.min(trialIndex + 1, TRIALS_PER_SESSION)} of{" "}
                {TRIALS_PER_SESSION}
              </p>
              <p className="text-[1rem] leading-snug text-ink-soft">
                {config.label} &middot; {config.n}-back
              </p>
            </div>
          </div>
          <SpeakerToggle />
        </div>
        <div className="h-2 w-full bg-brand-soft">
          <div
            className="h-2 bg-brand transition-[width] duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>
      </header>

      {storageDown && (
        <p
          role="status"
          className="shrink-0 border-b-2 border-line bg-brand-soft px-5 py-3 text-center text-[1rem] leading-snug text-ink"
        >
          Progress can’t be saved on this device, but you can still play.
        </p>
      )}

      <main ref={mainRef} className="relative flex flex-1 flex-col items-center justify-center px-5 pb-4">
        <p className="sr-only" aria-live="polite">
          {card ? `Card: ${card.label}` : ""}
          {feedback ? `. ${feedback.text}` : ""}
        </p>

        {card ? (
          <div
            key={`${trialIndex}-${card.id}`}
            className={[
              "card-pop flex aspect-square min-h-[240px] min-w-[240px] w-[min(78vw,320px)]",
              "flex-col items-center justify-center rounded-[2rem] border-2 shadow-card",
              feedback?.kind === "good"
                ? "border-success bg-success-soft"
                : "border-line bg-surface",
            ].join(" ")}
          >
            <span
              aria-hidden="true"
              data-testid="ingredient-emoji"
              className="text-[7rem] leading-none"
            >
              {card.emoji}
            </span>
            <p
              data-testid="ingredient-label"
              className="mt-2 text-[2rem] font-bold leading-tight text-ink"
            >
              {card.label}
            </p>
          </div>
        ) : (
          <div
            key="empty"
            className="flex aspect-square min-h-[240px] min-w-[240px] w-[min(78vw,320px)] items-center justify-center rounded-[2rem] border-2 border-dashed border-line bg-surface/60"
          >
            <span aria-hidden="true" className="text-[4rem] opacity-40">
              🥣
            </span>
          </div>
        )}

        {feedback ? (
          <div
            key={feedback.id}
            className={`toast-in absolute top-4 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-full px-8 py-3 text-[1.5rem] font-bold shadow-card ${
              feedback.kind === "good"
                ? "animate-pulse-good bg-success-soft text-success"
                : "animate-shake-soft bg-white text-ink"
            }`}
          >
            <span>{feedback.text}</span>
            {feedback.points < 0 ? (
              <span className="text-[1.25rem] font-bold text-muted">
                {feedback.points}
              </span>
            ) : null}
          </div>
        ) : null}
      </main>

      <div ref={actionRef} className="shrink-0 px-5 pb-5">
        <button
          type="button"
          onClick={handleTap}
          aria-label="Match — tap if this ingredient is the same as the one N steps earlier"
          className="flex h-[96px] w-full items-center justify-center rounded-2xl border-2 border-brand bg-brand text-[2.5rem] font-bold tracking-wide text-white shadow-button transition-transform active:translate-y-1 active:shadow-none"
        >
          MATCH
        </button>
      </div>

      {confirmQuit || paused ? (
        <div
          ref={dialogRef}
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-6 bg-cream/95 px-6 text-center"
          role="dialog"
          aria-modal="true"
          aria-label={confirmQuit ? "Quit this round?" : "Round paused"}
        >
          {confirmQuit ? (
            <>
              <p className="text-[1.75rem] font-bold leading-tight text-ink">
                Quit this round?
              </p>
              <p className="max-w-md text-[1.25rem] leading-snug text-ink-soft">
                Leaving now will not save this round.
              </p>
              <div className="flex w-full max-w-sm flex-col gap-4">
                <button
                  type="button"
                  onClick={keepPlaying}
                  className="flex h-16 w-full items-center justify-center rounded-2xl bg-brand text-[1.5rem] font-bold text-white shadow-button transition-transform active:translate-y-1 active:shadow-none"
                >
                  Keep playing
                </button>
                <button
                  type="button"
                  onClick={() => router.push("/")}
                  className="flex h-16 w-full items-center justify-center rounded-2xl border-2 border-line bg-surface text-[1.5rem] font-bold text-ink transition-transform active:scale-95"
                >
                  Quit round
                </button>
              </div>
            </>
          ) : (
            <>
              <p aria-hidden="true" className="text-[4rem] leading-none">
                ⏸️
              </p>
              <p className="text-[1.75rem] font-bold leading-tight text-ink">
                Round paused
              </p>
              <p className="max-w-md text-[1.25rem] leading-snug text-ink-soft">
                Take your time. The next card is waiting for you.
              </p>
              <button
                type="button"
                onClick={() => resumeRef.current()}
                className="flex h-16 w-full max-w-sm items-center justify-center rounded-2xl bg-brand text-[1.5rem] font-bold text-white shadow-button transition-transform active:translate-y-1 active:shadow-none"
              >
                Continue cooking
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

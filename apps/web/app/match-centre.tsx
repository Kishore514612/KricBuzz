'use client';

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';

interface Team {
  id: string;
  name: string;
}

interface Match {
  id: string;
  teams: Team[];
  status: string;
  currentCycle: number;
}

interface SavedScorecard {
  version: 1;
  savedAt: string;
  lastSeq: number;
  currentInnings?: number;
  target?: number | null;
  match: Match;
  balls: Ball[];
}

interface Player {
  id: string;
  name: string;
  teamId: string;
}

interface Ball {
  type: 'ball';
  matchId: string;
  seq: number;
  cycle: number;
  innings: number;
  over: number;
  legalBall: number;
  batter: Player;
  nonStriker: Player;
  bowler: Player;
  runsBat: number;
  extra: { type: string; runs: number } | null;
  wicket: { kind: string; out: Player } | null;
  commentary?: string | null;
  createdAt: string;
}

interface CurrentInnings {
  cycle: number;
  innings: number;
  latestSeq: number;
  target: number | null;
  balls: Ball[];
}

interface InningsSummaryMessage {
  type: 'summary';
  cycle: number;
  innings: number;
  text: string;
  highlights: [string, string, string];
}

interface ChatMessage {
  id: string;
  user: { id: string; name: string };
  text: string;
  createdAt: string;
}

interface User {
  id: string;
  name: string;
  email: string;
  role: 'fan' | 'admin';
}

interface Leader {
  rank: number;
  userId: string;
  name: string;
  points: number;
}

interface ApiError {
  error?: { code?: string; message?: string };
}

function normalizeApiUrl(value: string): string {
  const url = new URL(value);
  const path = url.pathname.replace(/\/+$/, '').replace(/(?:\/api)+$/i, '');
  url.pathname = `${path}/api`;
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

const apiUrl = normalizeApiUrl(
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api',
);
const scorecardStorageKey = 'krikbuzz-scorecard-v1-demo';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isInningsSummaryMessage(value: unknown): value is InningsSummaryMessage {
  return (
    isRecord(value) &&
    value.type === 'summary' &&
    Number.isSafeInteger(value.cycle) &&
    Number.isSafeInteger(value.innings) &&
    typeof value.text === 'string' &&
    Array.isArray(value.highlights) &&
    value.highlights.length === 3 &&
    value.highlights.every((highlight) => typeof highlight === 'string')
  );
}

function isSavedScorecard(value: unknown): value is SavedScorecard {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.match)) return false;
  const match = value.match;
  if (
    typeof value.savedAt !== 'string' ||
    !Number.isSafeInteger(value.lastSeq) ||
    (value.lastSeq as number) < 0 ||
    (value.currentInnings !== undefined &&
      value.currentInnings !== 1 &&
      value.currentInnings !== 2) ||
    (value.target !== undefined &&
      value.target !== null &&
      typeof value.target !== 'number') ||
    match.id !== 'demo' ||
    typeof match.status !== 'string' ||
    !Number.isSafeInteger(match.currentCycle) ||
    !Array.isArray(match.teams) ||
    !match.teams.every(
      (team) => isRecord(team) && typeof team.id === 'string' && typeof team.name === 'string',
    ) ||
    !Array.isArray(value.balls)
  ) {
    return false;
  }
  return value.balls.every(
    (ball) =>
      isRecord(ball) &&
      Number.isSafeInteger(ball.seq) &&
      Number.isSafeInteger(ball.cycle) &&
      Number.isSafeInteger(ball.innings) &&
      Number.isSafeInteger(ball.over) &&
      Number.isSafeInteger(ball.legalBall) &&
      typeof ball.runsBat === 'number' &&
      isRecord(ball.batter) &&
      typeof ball.batter.name === 'string' &&
      isRecord(ball.bowler) &&
      typeof ball.bowler.name === 'string' &&
      (ball.extra === null ||
        (isRecord(ball.extra) && typeof ball.extra.runs === 'number')) &&
      (ball.wicket === null ||
        (isRecord(ball.wicket) &&
          isRecord(ball.wicket.out) &&
          typeof ball.wicket.out.name === 'string')),
  );
}

function formatOvers(balls: number): string {
  return `${Math.floor(balls / 6)}.${balls % 6}`;
}

function totalRuns(ball: Ball): number {
  return ball.runsBat + (ball.extra?.runs ?? 0);
}

function decodeVapidPublicKey(value: string): ArrayBuffer {
  const padded = value + '='.repeat((4 - (value.length % 4)) % 4);
  const decoded = window.atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  const key = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) {
    key[index] = decoded.charCodeAt(index);
  }
  return key.buffer;
}

function legal(ball: Ball): boolean {
  return ball.extra?.type !== 'wide' && ball.extra?.type !== 'noball';
}

function deriveTarget(
  balls: Ball[],
  cycle: number,
  innings: number,
  inningsTarget: number | null,
): { cycle: number; innings: number; over: number } {
  const inningBalls = balls.filter(
    (ball) => ball.cycle === cycle && ball.innings === innings,
  );
  if (!inningBalls.length) return { cycle, innings, over: 0 };
  const latest = inningBalls[inningBalls.length - 1];
  const wickets = inningBalls.filter((ball) => ball.wicket).length;
  const legalBalls = inningBalls.filter(legal).length;
  const currentRuns = inningBalls.reduce((sum, ball) => sum + totalRuns(ball), 0);
  const inningsEnded =
    wickets >= 10 ||
    legalBalls >= 120 ||
    (innings === 2 && inningsTarget !== null && currentRuns >= inningsTarget);
  if (inningsEnded) {
    return innings === 1
      ? { cycle, innings: 2, over: 0 }
      : { cycle: cycle + 1, innings: 1, over: 0 };
  }
  const nextOver = latest.over + 1;
  if (nextOver <= 19) return { cycle, innings, over: nextOver };
  return innings === 1
    ? { cycle, innings: 2, over: 0 }
    : { cycle: cycle + 1, innings: 1, over: 0 };
}

async function requestJson<T>(
  path: string,
  token?: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set('content-type', 'application/json');
  if (token) headers.set('authorization', `Bearer ${token}`);
  const response = await fetch(`${apiUrl}${path}`, { ...init, headers });
  const body: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof (body as ApiError).error?.message === 'string'
        ? (body as ApiError).error!.message!
        : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return body as T;
}

export function MatchCentre() {
  const [match, setMatch] = useState<Match | null>(null);
  const [matchError, setMatchError] = useState('');
  const [balls, setBalls] = useState<Ball[]>([]);
  const [activeInnings, setActiveInnings] = useState(1);
  const [inningsTarget, setInningsTarget] = useState<number | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [scorecardUpdatedAt, setScorecardUpdatedAt] = useState<string | null>(null);
  const [feedError, setFeedError] = useState('');
  const [connection, setConnection] = useState<'connecting' | 'live' | 'recovering'>('connecting');
  const [viewerCount, setViewerCount] = useState<number | null>(null);
  const [inningsSummary, setInningsSummary] = useState<InningsSummaryMessage | null>(null);
  const [commentary, setCommentary] = useState<Record<number, string>>({});
  const [chats, setChats] = useState<ChatMessage[]>([]);
  const [chatHistoryLoaded, setChatHistoryLoaded] = useState(false);
  const [leaderboard, setLeaderboard] = useState<Leader[]>([]);
  const [leaderboardLoading, setLeaderboardLoading] = useState(true);
  const [leaderboardError, setLeaderboardError] = useState('');
  const [token, setToken] = useState('');
  const [user, setUser] = useState<User | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [signup, setSignup] = useState(false);
  const [authError, setAuthError] = useState('');
  const [chatError, setChatError] = useState('');
  const [askError, setAskError] = useState('');
  const [askAnswer, setAskAnswer] = useState('');
  const [speechSupported, setSpeechSupported] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [pushPublicKey, setPushPublicKey] = useState<string | null>(null);
  const [pushAvailable, setPushAvailable] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushMessage, setPushMessage] = useState('');
  const [pushBusy, setPushBusy] = useState(false);
  const [selectedBucket, setSelectedBucket] = useState<'0-5' | '6-10' | '11+' | null>(null);
  const [predictionMessage, setPredictionMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const lastSeq = useRef(0);
  const restoringScorecard = useRef(false);
  const hasSavedCursor = useRef(false);
  const activeScope = useRef<{ cycle: number; innings: number } | null>(null);
  const ballsRef = useRef<Ball[]>([]);
  const seenChat = useRef(new Set<string>());
  const socketRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    setSpeechSupported(
      'speechSynthesis' in window &&
        typeof SpeechSynthesisUtterance !== 'undefined',
    );
    return () => window.speechSynthesis?.cancel();
  }, []);

  useEffect(() => {
    let hasSavedScorecard = false;
    try {
      const saved = window.localStorage.getItem(scorecardStorageKey);
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        if (isSavedScorecard(parsed)) {
          hasSavedScorecard = true;
          restoringScorecard.current = true;
          const savedBalls = [...parsed.balls].sort((left, right) => left.seq - right.seq);
          const cycleBalls = savedBalls.filter(
            (ball) => ball.cycle === parsed.match.currentCycle,
          );
          const currentInnings =
            parsed.currentInnings ?? cycleBalls.at(-1)?.innings ?? 1;
          const inningsBalls = cycleBalls.filter(
            (ball) => ball.innings === currentInnings,
          );
          const firstInningsRuns = cycleBalls
            .filter((ball) => ball.innings === 1)
            .reduce((sum, ball) => sum + totalRuns(ball), 0);
          const savedTarget =
            parsed.target ??
            (currentInnings === 2 && firstInningsRuns > 0
              ? firstInningsRuns + 1
              : null);
          const lastSavedSeq = Math.max(
            parsed.lastSeq,
            ...savedBalls.map((ball) => ball.seq),
          );
          setMatch(parsed.match);
          setActiveInnings(currentInnings);
          setInningsTarget(savedTarget);
          activeScope.current = {
            cycle: parsed.match.currentCycle,
            innings: currentInnings,
          };
          ballsRef.current = inningsBalls;
          setBalls(inningsBalls);
          setCommentary(
            Object.fromEntries(
              inningsBalls
                .filter((ball) => ball.commentary)
                .map((ball) => [ball.seq, ball.commentary as string]),
            ),
          );
          setScorecardUpdatedAt(parsed.savedAt);
          lastSeq.current = lastSavedSeq;
          hasSavedCursor.current = lastSavedSeq > 0;
        } else {
          window.localStorage.removeItem(scorecardStorageKey);
        }
      }
    } catch (error) {
      console.warn(
        'Unable to restore the saved scorecard',
        error instanceof Error ? error.message : String(error),
      );
    }
    setIsOnline(window.navigator.onLine);
    const storedToken = window.sessionStorage.getItem('krikbuzz-token');
    const storedUser = window.sessionStorage.getItem('krikbuzz-user');
    if (storedToken && storedUser) {
      setToken(storedToken);
      setUser(JSON.parse(storedUser) as User);
    }
    requestJson<{ matches: Match[] }>('/matches')
      .then((data) => {
        const demo = data.matches.find((entry) => entry.id === 'demo');
        if (!demo) throw new Error('The demo match is not available.');
        setMatch(demo);
      })
      .catch((error: unknown) => {
        if (!hasSavedScorecard) {
          setMatchError(error instanceof Error ? error.message : 'Unable to load match.');
        }
      });
  }, []);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    void navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
      console.error(
        'Service worker registration failed',
        error instanceof Error ? error.message : String(error),
      );
    });
  }, []);

  useEffect(() => {
    if (!match) return;
    if (restoringScorecard.current) {
      restoringScorecard.current = false;
      return;
    }
    const savedAt = new Date().toISOString();
    const snapshot: SavedScorecard = {
      version: 1,
      savedAt,
      lastSeq: lastSeq.current,
      currentInnings: activeInnings,
      target: inningsTarget,
      match,
      balls: balls.filter(
        (ball) =>
          ball.cycle === match.currentCycle && ball.innings === activeInnings,
      ),
    };
    try {
      window.localStorage.setItem(scorecardStorageKey, JSON.stringify(snapshot));
      setScorecardUpdatedAt(savedAt);
    } catch (error) {
      console.error(
        'Unable to save the scorecard for offline use',
        error instanceof Error ? error.message : String(error),
      );
    }
  }, [match, balls, activeInnings, inningsTarget]);

  useEffect(() => {
    if (!match) return;
    let disposed = false;
    const setupPush = async () => {
      if (!('serviceWorker' in navigator)) {
        setPushMessage('Wicket alerts are not supported by this browser.');
        return;
      }
      try {
        const registration = await navigator.serviceWorker.register('/sw.js');
        if (typeof PushManager === 'undefined' || typeof Notification === 'undefined') {
          setPushMessage('Wicket alerts are not supported by this browser.');
          return;
        }
        const { publicKey } = await requestJson<{ publicKey: string | null }>(
          '/notifications/public-key',
        );
        if (disposed) return;
        if (!publicKey) {
          setPushMessage('Wicket alerts are not configured on this server.');
          return;
        }
        const subscription = await registration.pushManager.getSubscription();
        if (disposed) return;
        setPushPublicKey(publicKey);
        setPushAvailable(true);
        setPushSubscribed(Boolean(subscription));
        setPushMessage(
          subscription ? 'Wicket alerts are enabled.' : 'Get a browser alert for each wicket.',
        );
      } catch (error) {
        if (disposed) return;
        setPushMessage(
          error instanceof Error ? error.message : 'Unable to set up wicket alerts.',
        );
      }
    };
    void setupPush();
    return () => {
      disposed = true;
    };
  }, [match?.id]);

  const addBall = useCallback((ball: Ball) => {
    if (!Number.isSafeInteger(ball.seq) || ball.seq <= lastSeq.current) return;
    lastSeq.current = ball.seq;
    hasSavedCursor.current = true;
    const previousScope = activeScope.current;
    const scopeChanged =
      previousScope?.cycle !== ball.cycle ||
      previousScope?.innings !== ball.innings;
    activeScope.current = { cycle: ball.cycle, innings: ball.innings };
    if (scopeChanged) {
      if (ball.innings === 2 && previousScope?.cycle === ball.cycle) {
        const firstInningsRuns = ballsRef.current
          .filter((existing) => existing.cycle === ball.cycle && existing.innings === 1)
          .reduce((sum, existing) => sum + totalRuns(existing), 0);
        setInningsTarget(firstInningsRuns + 1);
      } else if (ball.innings === 1) {
        setInningsTarget(null);
      }
    }
    setActiveInnings(ball.innings);
    setMatch((current) =>
      current && current.currentCycle !== ball.cycle
        ? { ...current, currentCycle: ball.cycle }
        : current,
    );
    if (scopeChanged) {
      setCommentary(ball.commentary ? { [ball.seq]: ball.commentary } : {});
    } else if (ball.commentary) {
      const text = ball.commentary;
      setCommentary((previous) => ({ ...previous, [ball.seq]: text }));
    }
    const nextBalls = scopeChanged
      ? [ball]
      : [...ballsRef.current, ball].sort((left, right) => left.seq - right.seq);
    ballsRef.current = nextBalls;
    setBalls(nextBalls);
  }, []);

  const refreshLeaderboard = useCallback(async (matchId: string) => {
    setLeaderboardLoading(true);
    try {
      const response = await requestJson<{ leaderboard: Leader[] }>(
        `/matches/${matchId}/leaderboard`,
      );
      setLeaderboard(response.leaderboard);
      setLeaderboardError('');
    } catch (error) {
      setLeaderboardError(error instanceof Error ? error.message : 'Unable to load leaderboard.');
    } finally {
      setLeaderboardLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!match) return;
    const matchId = match.id;
    let disposed = false;
    let attempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let processing = Promise.resolve();

    const fetchMissedBalls = async (): Promise<boolean> => {
      try {
        const missed = await requestJson<{ balls: Ball[] }>(
          `/matches/${matchId}/balls?since=${lastSeq.current}`,
        );
        for (const ball of missed.balls) addBall(ball);
        setFeedError('');
        return true;
      } catch (error) {
        setFeedError(error instanceof Error ? error.message : 'Unable to recover missed balls.');
        setConnection('recovering');
        return false;
      }
    };

    const fetchCurrentInnings = async (): Promise<boolean> => {
      try {
        const current = await requestJson<CurrentInnings>(
          `/matches/${matchId}/balls/current`,
        );
        if (disposed) return false;
        activeScope.current = { cycle: current.cycle, innings: current.innings };
        setActiveInnings(current.innings);
        setInningsTarget(current.target);
        setMatch((previous) =>
          previous && previous.currentCycle !== current.cycle
            ? { ...previous, currentCycle: current.cycle }
            : previous,
        );
        ballsRef.current = current.balls;
        setBalls(current.balls);
        setCommentary(
          Object.fromEntries(
            current.balls
              .filter((ball) => ball.commentary)
              .map((ball) => [ball.seq, ball.commentary as string]),
          ),
        );
        lastSeq.current = Math.max(
          current.latestSeq,
          ...current.balls.map((ball) => ball.seq),
        );
        hasSavedCursor.current = lastSeq.current > 0;
        setFeedError('');
        return true;
      } catch (error) {
        if (disposed) return false;
        setFeedError(
          error instanceof Error ? error.message : 'Unable to load the current innings.',
        );
        setConnection('recovering');
        return false;
      }
    };

    const handleBall = async (ball: Ball) => {
      if (ball.seq <= lastSeq.current) return;
      if (ball.seq > lastSeq.current + 1) {
        const recovered = await fetchMissedBalls();
        if (!recovered || ball.seq <= lastSeq.current) return;
        if (ball.seq > lastSeq.current + 1) return;
      }
      addBall(ball);
      setFeedError('');
    };

    const open = () => {
      if (disposed) return;
      if (
        socketRef.current &&
        (socketRef.current.readyState === WebSocket.OPEN ||
          socketRef.current.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }
      setConnection(attempt === 0 ? 'connecting' : 'recovering');
      const socketUrl = new URL(apiUrl);
      socketUrl.protocol = socketUrl.protocol === 'https:' ? 'wss:' : 'ws:';
      socketUrl.pathname = '/ws';
      socketUrl.search = new URLSearchParams({
        matchId,
        since: String(lastSeq.current),
      }).toString();
      const socket = new WebSocket(socketUrl);
      socketRef.current = socket;

      socket.onopen = () => {
        attempt = 0;
        setConnection('recovering');
        void fetchMissedBalls().then((recovered) => {
          if (recovered) setConnection('live');
        });
        void refreshLeaderboard(matchId);
      };
      socket.onmessage = (event) => {
        processing = processing.then(async () => {
          const message: unknown = JSON.parse(String(event.data));
          if (typeof message !== 'object' || message === null || !('type' in message)) return;
          const envelope = message as Record<string, unknown>;
          if (envelope.type === 'ball') {
            await handleBall(message as Ball);
          } else if (envelope.type === 'commentary' && typeof envelope.ballSeq === 'number' && typeof envelope.text === 'string') {
            setCommentary((previous) => ({ ...previous, [envelope.ballSeq as number]: envelope.text as string }));
            ballsRef.current = ballsRef.current.map((ball) =>
              ball.seq === envelope.ballSeq
                ? { ...ball, commentary: envelope.text as string }
                : ball,
            );
            setBalls(ballsRef.current);
          } else if (envelope.type === 'chat' && typeof envelope.id === 'string') {
            addChat(envelope as unknown as ChatMessage);
          } else if (envelope.type === 'chat_history' && Array.isArray(envelope.messages)) {
            const history = envelope.messages as ChatMessage[];
            seenChat.current = new Set(history.map((messageItem) => messageItem.id));
            setChats(history);
            setChatHistoryLoaded(true);
          } else if (envelope.type === 'over_result') {
            await refreshLeaderboard(matchId);
          } else if (
            envelope.type === 'viewers' &&
            Number.isSafeInteger(envelope.count) &&
            (envelope.count as number) >= 0
          ) {
            setViewerCount(envelope.count as number);
          } else if (envelope.type === 'summary') {
            if (isInningsSummaryMessage(message)) setInningsSummary(message);
            await fetchCurrentInnings();
          }
        }).catch((error: unknown) => {
          setFeedError(error instanceof Error ? error.message : 'Unable to process live update.');
        });
      };
      socket.onerror = () => socket.close();
      socket.onclose = () => {
        if (disposed) return;
        setViewerCount(null);
        setConnection('recovering');
        attempt += 1;
        const base = Math.min(30_000, 500 * 2 ** Math.min(attempt, 6));
        reconnectTimer = setTimeout(open, base * (0.75 + Math.random() * 0.5));
      };
    };

    const addChat = (message: ChatMessage) => {
      if (seenChat.current.has(message.id)) return;
      seenChat.current.add(message.id);
      setChats((previous) => [...previous, message].slice(-50));
    };
    const handleOnline = () => {
      setIsOnline(true);
      if (hasSavedCursor.current) {
        void fetchMissedBalls();
      } else {
        void fetchCurrentInnings().then((loaded) => {
          if (loaded && socketRef.current?.readyState !== WebSocket.OPEN) open();
        });
      }
    };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    const initialize = async () => {
      if (hasSavedCursor.current) {
        open();
        return;
      }
      const loaded = await fetchCurrentInnings();
      if (loaded) {
        open();
      } else if (!disposed) {
        reconnectTimer = setTimeout(() => void initialize(), 5000);
      }
    };
    void initialize();
    void refreshLeaderboard(matchId);
    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      socketRef.current?.close();
    };
  }, [match?.id, addBall, refreshLeaderboard]);

  useEffect(() => {
    if (token) {
      window.sessionStorage.setItem('krikbuzz-token', token);
      if (user) window.sessionStorage.setItem('krikbuzz-user', JSON.stringify(user));
    } else {
      window.sessionStorage.removeItem('krikbuzz-token');
      window.sessionStorage.removeItem('krikbuzz-user');
    }
  }, [token, user]);

  const cycle = match?.currentCycle ?? 1;
  const cycleBalls = useMemo(
    () => balls.filter((ball) => ball.cycle === cycle),
    [balls, cycle],
  );
  const latestInnings = activeInnings;
  const inningsBalls = cycleBalls.filter((ball) => ball.innings === activeInnings);
  const runs = inningsBalls.reduce((sum, ball) => sum + totalRuns(ball), 0);
  const wickets = inningsBalls.filter((ball) => ball.wicket).length;
  const legalBalls = inningsBalls.filter(legal).length;
  const runRate = legalBalls === 0 ? 0 : (runs * 6) / legalBalls;
  const target = deriveTarget(balls, cycle, activeInnings, inningsTarget);

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setAuthError('');
    const data = new FormData(event.currentTarget);
    const body = {
      email: String(data.get('email')),
      password: String(data.get('password')),
      ...(signup ? { name: String(data.get('name')) } : {}),
    };
    try {
      const path = signup ? '/auth/signup' : '/auth/login';
      const response = await requestJson<{ token: string; user: User }>(path, undefined, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setToken(response.token);
      setUser(response.user);
      setAuthOpen(false);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Unable to authenticate.');
    } finally {
      setBusy(false);
    }
  }

  async function submitPrediction() {
    if (!token || !selectedBucket || !match) return;
    setBusy(true);
    setPredictionMessage('');
    try {
      await requestJson(`/matches/${match.id}/predictions`, token, {
        method: 'POST',
        body: JSON.stringify({
          innings: target.innings,
          over: target.over,
          bucket: selectedBucket,
        }),
      });
      const nextCycle = target.cycle !== match.currentCycle
        ? `cycle ${target.cycle}, `
        : '';
      setPredictionMessage(
        `Prediction saved for ${nextCycle}innings ${target.innings}, over ${target.over + 1}.`,
      );
      setSelectedBucket(null);
    } catch (error) {
      setPredictionMessage(error instanceof Error ? error.message : 'Unable to save prediction.');
    } finally {
      setBusy(false);
    }
  }

  async function submitChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || !match) {
      setChatError('Sign in to join the chat.');
      return;
    }
    const form = event.currentTarget;
    const text = String(new FormData(form).get('text') ?? '');
    setBusy(true);
    setChatError('');
    try {
      const response = await requestJson<{ message: ChatMessage }>(
        `/matches/${match.id}/chat`,
        token,
        { method: 'POST', body: JSON.stringify({ text }) },
      );
      addPostedChat(response.message);
      form.reset();
    } catch (error) {
      setChatError(error instanceof Error ? error.message : 'Unable to send message.');
    } finally {
      setBusy(false);
    }
  }

  async function submitAsk(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || !match) {
      setAskError('Sign in to ask the match.');
      return;
    }
    const question = String(new FormData(event.currentTarget).get('question') ?? '');
    setBusy(true);
    setAskError('');
    window.speechSynthesis?.cancel();
    setSpeaking(false);
    setAskAnswer('');
    try {
      const response = await requestJson<{ answer: string }>(
        `/matches/${match.id}/ask`,
        token,
        { method: 'POST', body: JSON.stringify({ question }) },
      );
      setAskAnswer(response.answer);
    } catch (error) {
      setAskError(error instanceof Error ? error.message : 'Unable to answer right now.');
    } finally {
      setBusy(false);
    }
  }

  function toggleAnswerSpeech() {
    if (!speechSupported || !askAnswer) return;
    if (speaking) {
      window.speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(askAnswer);
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    setSpeaking(true);
  }

  async function toggleWicketAlerts() {
    if (!pushAvailable || !pushPublicKey || !match) return;
    setPushBusy(true);
    setPushMessage('');
    try {
      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      if (existing) {
        await requestJson('/notifications/subscribe', undefined, {
          method: 'DELETE',
          body: JSON.stringify({ subscription: existing.toJSON() }),
        });
        await existing.unsubscribe();
        setPushSubscribed(false);
        setPushMessage('Wicket alerts are disabled.');
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setPushMessage('Allow notifications in your browser to receive wicket alerts.');
        return;
      }
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeVapidPublicKey(pushPublicKey),
      });
      try {
        await requestJson('/notifications/subscribe', undefined, {
          method: 'POST',
          body: JSON.stringify({
            matchId: match.id,
            subscription: subscription.toJSON(),
          }),
        });
      } catch (error) {
        await subscription.unsubscribe();
        throw error;
      }
      setPushSubscribed(true);
      setPushMessage('Wicket alerts are enabled.');
    } catch (error) {
      setPushMessage(
        error instanceof Error ? error.message : 'Unable to update wicket alerts.',
      );
    } finally {
      setPushBusy(false);
    }
  }

  async function simulate(action?: string, actionRuns?: number) {
    if (!token || !match || user?.role !== 'admin') return;
    setBusy(true);
    try {
      await requestJson(`/matches/${match.id}/simulate`, token, {
        method: 'POST',
        ...(action ? { body: JSON.stringify(action === 'runs' ? { action, runs: actionRuns } : { action }) } : {}),
      });
    } catch (error) {
      setFeedError(error instanceof Error ? error.message : 'Simulation action failed.');
    } finally {
      setBusy(false);
    }
  }

  const addChat = (message: ChatMessage) => {
    if (seenChat.current.has(message.id)) return;
    seenChat.current.add(message.id);
    setChats((previous) => [...previous, message].slice(-50));
  };

  const addPostedChat = (message: ChatMessage) => addChat(message);

  const recentBalls = [...inningsBalls].reverse().slice(0, 12);
  const teams = match?.teams ?? [];
  const offline = !isOnline || connection === 'recovering';

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Krikbuzz Live home">
          <span className="brand-mark" aria-hidden="true">K</span>
          <span>KRIKBUZZ <b>LIVE</b></span>
        </a>
        <div className="top-actions">
          <span className={`connection ${connection}`}>
            <span aria-hidden="true" />{connection === 'live' ? 'LIVE' : connection === 'recovering' ? 'RECONNECTING' : 'CONNECTING'}
          </span>
          {viewerCount !== null && (
            <span className="viewer-count" aria-live="polite">
              {viewerCount} watching
            </span>
          )}
          {user ? (
            <button className="button button-quiet" onClick={() => { setToken(''); setUser(null); }}>
              {user.name} · Sign out
            </button>
          ) : (
            <button className="button button-quiet" onClick={() => setAuthOpen(true)}>Sign in</button>
          )}
        </div>
      </header>

      <section className="hero hero-compact">
        <p className="eyebrow">YOUR MATCH CENTRE <span>·</span> CYCLE {cycle}</p>
        <h1>Every ball<br />has a story.</h1>
        <p className="intro">Follow the action live, make your call for the next over, and join the conversation.</p>
      </section>

      <div className="dashboard-grid">
        <section className="panel score-panel" aria-labelledby="score-title">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">DEMO MATCH</p>
              <h2 id="score-title">Live scoreboard</h2>
            </div>
            {offline ? (
              <span className="connection recovering">OFFLINE</span>
            ) : (
              <span className="live-pill"><span /> LIVE</span>
            )}
          </div>
          {offline && (
            <p className="subtle" role="status" aria-live="polite">
              {scorecardUpdatedAt
                ? `Offline, last updated ${new Date(scorecardUpdatedAt).toLocaleString()}`
                : 'Offline, no saved scorecard yet.'}
            </p>
          )}
          {matchError ? (
            <div className="match-state" role="alert"><strong>Match unavailable</strong><span>{matchError}</span></div>
          ) : !match ? (
            <div className="match-state" role="status" aria-live="polite"><strong>Connecting to the match…</strong><span>Loading match details.</span></div>
          ) : (
            <>
              <div className="score-summary" aria-live="polite" aria-atomic="true">
                <span className="innings-tag">INNINGS {latestInnings}</span>
                <strong>{runs}<span>/{wickets}</span></strong>
                <span className="overs">{formatOvers(legalBalls)} overs <i>·</i> RR {runRate.toFixed(2)}</span>
              </div>
              <div className="teams">
                {teams.map((team, index) => (
                  <div className="team-row" key={team.id}>
                    <span className={`team-badge team-${index + 1}`} aria-hidden="true">{team.name.slice(0, 1)}</span>
                    <span>{team.name}</span>
                    <span className="team-score">
                      {cycleBalls.some((ball) => ball.innings === index + 1)
                        ? (() => {
                            const side = cycleBalls.filter((ball) => ball.innings === index + 1);
                            return `${side.reduce((sum, ball) => sum + totalRuns(ball), 0)}/${side.filter((ball) => ball.wicket).length}`;
                          })()
                        : '—'}
                    </span>
                  </div>
                ))}
              </div>
              {feedError && <p className="inline-error" role="alert">{feedError}</p>}
            </>
          )}
        </section>

        {inningsSummary && (
          <section className="panel" aria-labelledby="innings-summary-title" aria-live="polite">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">CYCLE {inningsSummary.cycle} · INNINGS {inningsSummary.innings}</p>
                <h2 id="innings-summary-title">Innings summary</h2>
              </div>
            </div>
            <p className="section-copy">{inningsSummary.text}</p>
            <ol>
              {inningsSummary.highlights.map((highlight, index) => (
                <li key={`${inningsSummary.cycle}-${inningsSummary.innings}-${index}`}>
                  {highlight}
                </li>
              ))}
            </ol>
          </section>
        )}

        <section className="panel prediction-panel" aria-labelledby="prediction-title">
          <div className="panel-heading">
            <div><p className="eyebrow">CALL THE NEXT OVER</p><h2 id="prediction-title">Your prediction</h2></div>
          </div>
          <p className="section-copy">Pick the total runs in innings {target.innings}, over {target.over + 1}.</p>
          <div className="bucket-options" role="group" aria-label="Predicted runs">
            {(['0-5', '6-10', '11+'] as const).map((bucket) => (
              <button
                className={`bucket-button${selectedBucket === bucket ? ' selected' : ''}`}
                aria-pressed={selectedBucket === bucket}
                key={bucket}
                onClick={() => setSelectedBucket(bucket)}
              >
                <strong>{bucket}</strong><span>RUNS</span>
              </button>
            ))}
          </div>
          {user ? (
            <button className="button button-primary full-width" disabled={!selectedBucket || busy} onClick={submitPrediction}>
              Lock in prediction
            </button>
          ) : (
            <button className="button button-primary full-width" onClick={() => setAuthOpen(true)}>Sign in to predict</button>
          )}
          {predictionMessage && <p className="inline-note" role="status">{predictionMessage}</p>}
        </section>

        <section className="panel feed-panel" aria-labelledby="feed-title">
          <div className="panel-heading">
            <div><p className="eyebrow">BALL BY BALL</p><h2 id="feed-title">Live feed</h2></div>
            <span className="subtle">{inningsBalls.length} deliveries</span>
          </div>
          {feedError && !inningsBalls.length ? (
            <div className="match-state" role="alert"><strong>Feed unavailable</strong><span>{feedError}</span></div>
          ) : recentBalls.length ? (
            <ol className="ball-list" aria-live="polite">
              {recentBalls.map((ball) => (
                <li key={ball.seq} className="ball-item">
                  <span className="ball-over">{ball.over + 1}.{ball.legalBall}</span>
                  <span className={`ball-result${ball.wicket ? ' wicket' : ''}`}>
                    {ball.wicket ? 'W' : ball.extra?.type === 'wide' ? 'WD' : ball.extra?.type === 'noball' ? 'NB' : totalRuns(ball)}
                  </span>
                  <div className="ball-description">
                    <strong>{ball.wicket ? `${ball.wicket.out.name} out` : `${ball.batter.name} · ${ball.bowler.name}`}</strong>
                    <span>{commentary[ball.seq] ?? ball.commentary ?? `${totalRuns(ball)} run${totalRuns(ball) === 1 ? '' : 's'} on the delivery`}</span>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <div className="match-state" role="status"><strong>Waiting for the first delivery</strong><span>The simulator will add balls here as they are bowled.</span></div>
          )}
        </section>

        <section className="panel leaderboard-panel" aria-labelledby="leaderboard-title">
          <div className="panel-heading">
            <div><p className="eyebrow">FAN CHALLENGE</p><h2 id="leaderboard-title">Leaderboard</h2></div>
          </div>
          {leaderboardLoading ? (
            <div className="match-state" role="status" aria-live="polite"><strong>Loading leaderboard…</strong></div>
          ) : leaderboardError ? (
            <div className="match-state" role="alert"><strong>Leaderboard unavailable</strong><span>{leaderboardError}</span></div>
          ) : leaderboard.length ? (
            <ol className="leader-list">
              {leaderboard.slice(0, 5).map((leader) => (
                <li key={leader.userId}>
                  <span className="leader-rank">{String(leader.rank).padStart(2, '0')}</span>
                  <span>{leader.name}</span>
                  <strong>{leader.points}<small> pts</small></strong>
                </li>
              ))}
            </ol>
          ) : (
            <div className="match-state"><strong>No scores yet</strong><span>Make a prediction to enter the leaderboard.</span></div>
          )}
        </section>

        <section className="panel chat-panel" aria-labelledby="chat-title">
          <div className="panel-heading">
            <div><p className="eyebrow">FAN CHAT</p><h2 id="chat-title">Join the conversation</h2></div>
          </div>
          <div className="chat-list" aria-live="polite">
            {!chatHistoryLoaded ? (
              <p className="subtle empty-chat" role="status">Connecting to chat…</p>
            ) : chats.length ? chats.slice(-50).map((message) => (
              <article className="chat-message" key={message.id}>
                <strong>{message.user.name}</strong><time>{new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                <p>{message.text}</p>
              </article>
            )) : <p className="subtle empty-chat">No messages yet. Start the chat.</p>}
          </div>
          <form className="inline-form" onSubmit={submitChat}>
            <label className="sr-only" htmlFor="chat-text">Chat message</label>
            <input id="chat-text" name="text" maxLength={300} minLength={1} placeholder={user ? 'Say something about the match…' : 'Sign in to chat'} disabled={!user || busy} required />
            <button className="button button-primary" disabled={!user || busy}>Send</button>
          </form>
          {chatError && <p className="inline-error" role="alert">{chatError}</p>}
        </section>

        <section className="panel ask-panel" aria-labelledby="ask-title">
          <div className="panel-heading">
            <div><p className="eyebrow">MATCH DATA, ANSWERED</p><h2 id="ask-title">Ask the match</h2></div>
          </div>
          <form className="ask-form" onSubmit={submitAsk}>
            <label className="sr-only" htmlFor="question">Question about the match</label>
            <input id="question" name="question" maxLength={500} placeholder="Who is the top scorer?" disabled={!user || busy} required />
            <button className="button button-primary" disabled={!user || busy}>Ask</button>
          </form>
          {!user && <p className="subtle">Sign in to ask a question.</p>}
          {askError && <p className="inline-error" role="alert">{askError}</p>}
          {askAnswer && (
            <div className="answer" role="status">
              <p>{askAnswer}</p>
              {speechSupported && (
                <button
                  className="button button-quiet"
                  type="button"
                  onClick={toggleAnswerSpeech}
                >
                  {speaking ? 'Stop speaking' : 'Speak answer'}
                </button>
              )}
              {!speechSupported && (
                <p className="subtle">Speech is not supported by this browser.</p>
              )}
            </div>
          )}
          <div className="admin-actions">
            <button
              className="button button-quiet"
              type="button"
              disabled={!pushAvailable || pushBusy}
              onClick={() => void toggleWicketAlerts()}
            >
              {pushBusy
                ? 'Updating alerts…'
                : pushSubscribed
                  ? 'Disable wicket alerts'
                  : 'Enable wicket alerts'}
            </button>
          </div>
          {pushMessage && <p className="subtle" role="status">{pushMessage}</p>}
        </section>

        {user?.role === 'admin' && (
          <section className="panel admin-panel" aria-labelledby="admin-title">
            <div className="panel-heading"><div><p className="eyebrow">ADMIN</p><h2 id="admin-title">Simulator controls</h2></div></div>
            <div className="admin-actions">
              <button className="button button-quiet" disabled={busy} onClick={() => simulate()}>Random ball</button>
              <button className="button button-quiet" disabled={busy} onClick={() => simulate('wicket')}>Force wicket</button>
              <button className="button button-quiet" disabled={busy} onClick={() => simulate('four')}>Force four</button>
              <button className="button button-quiet" disabled={busy} onClick={() => simulate('six')}>Force six</button>
              <button className="button button-quiet" disabled={busy} onClick={() => simulate('runs', 0)}>Force dot</button>
            </div>
          </section>
        )}
      </div>

      <footer className="footer"><span>MADE FOR THE LOVE OF CRICKET</span><span>BUILT BALL BY BALL</span></footer>

      {authOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setAuthOpen(false); }}>
          <section className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-title">
            <button className="modal-close" aria-label="Close sign-in form" onClick={() => setAuthOpen(false)}>×</button>
            <p className="eyebrow">{signup ? 'CREATE YOUR FAN ACCOUNT' : 'WELCOME BACK'}</p>
            <h2 id="auth-title">{signup ? 'Join the match.' : 'Sign in.'}</h2>
            <form className="auth-form" onSubmit={submitAuth}>
              {signup && <><label htmlFor="auth-name">Name</label><input id="auth-name" name="name" maxLength={80} required /></>}
              <label htmlFor="auth-email">Email</label><input id="auth-email" name="email" type="email" maxLength={254} required />
              <label htmlFor="auth-password">Password</label><input id="auth-password" name="password" type="password" minLength={8} maxLength={72} required />
              {authError && <p className="inline-error" role="alert">{authError}</p>}
              <button className="button button-primary full-width" disabled={busy}>{signup ? 'Create account' : 'Sign in'}</button>
            </form>
            <button className="text-button" onClick={() => { setSignup(!signup); setAuthError(''); }}>
              {signup ? 'Already have an account? Sign in' : 'New to Krikbuzz? Create an account'}
            </button>
          </section>
        </div>
      )}
    </main>
  );
}

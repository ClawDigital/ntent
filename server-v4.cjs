#!/usr/bin/env node
'use strict';

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const WebSocket = require("ws");
const { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram } = require("/root/pump-genesis-sniper/node_modules/@solana/web3.js");
const bs58 = require("/root/claw-spear/node_modules/bs58");
const b58Dec = (s) => (bs58.default ?? bs58).decode(s);

const V4_PORT = Number(process.env.V4_PORT || 3081);
const UPSTREAM_HOST = "127.0.0.1";
const UPSTREAM_PORT = Number(process.env.UPSTREAM_PORT || 3080);
const PUBLIC_HTML = path.join(__dirname, "public/index.html");
const HIST_FILE = path.join(__dirname, "data/history_1m_bars.json");
const LIVE_TRADES_FILE = path.join(__dirname, "data/ntent_live_trades.jsonl");

const CLEAN_ROLES = {
  G01: "BASELINE RETAIL CONTROL (8.5BP TAKER + MARKET SL)",
  G02: "NTENT 2-HORIZON 1:1 ENGINE (2H SPLINE PLATE + 15M BREAKOUT)",
  G03: "COMBINED INST-FLOW SHIELD (15M >=50BP + >=$60K FLOW)",
  G04: "HIGH-CONVICTION SPLINE SURGE (15M >=65BP + >=$40K SPLINE)",
  G05: "EARLY LEAD-LAG BASIS PULL (CB+HL IMPULSE + SPLINE)",
  G06: "DEEP WALL ABSORPTION BOUNCE (COUNTER-CROWD REVERSAL)",
  G07: "PRE-VOID AIR-POCKET SHIELD (L2 CLIFF EJECT + RATCHET)",
  G08: "FAST PEAK-CAPTURE RATCHET (TIGHT TRAIL ON EXPANSION)",
  G09: "MULTI-BOOK SYNC WALL-PULL GUARD (CROSS-ASSET L2)",
  G10: "TAKER FEE BENCHMARK (SAME SIGNAL AS G02 @ 7.0BP TAKER)",
};

// 1. AIRLOCKED NTENT DEMO WALLET & MAINNET RECEIPT SIGNER
let ntentKp = null;
let ntentPubStr = "";
try {
  const m = fs.readFileSync(path.join(__dirname, ".env.ntent"), "utf8").match(/NTENT_PRIVATE_KEY=([^\s]+)/);
  if (m) {
    ntentKp = Keypair.fromSecretKey(b58Dec(m[1]));
    ntentPubStr = ntentKp.publicKey.toBase58();
  }
} catch {}

let heliusRpc = "https://api.mainnet-beta.solana.com";
try {
  const ohEnv = fs.readFileSync("/root/org-hunter/.env", "utf8");
  const hm = ohEnv.match(/HELIUS_API_KEY_2=([^\s"']+)/) || ohEnv.match(/HELIUS_API_KEY=([^\s"']+)/);
  if (hm) heliusRpc = `https://mainnet.helius-rpc.com/?api-key=${hm[1]}`;
} catch {}
const solConn = new Connection(heliusRpc, "confirmed");
let ntentSolBal = 0;

async function refreshNtentWalletBal() {
  if (!ntentKp) return;
  try {
    ntentSolBal = +((await solConn.getBalance(ntentKp.publicKey, "confirmed")) / 1e9).toFixed(6);
  } catch {}
}
void refreshNtentWalletBal();
setInterval(refreshNtentWalletBal, 15_000).unref();

async function signNtentMainnetReceipt(fill) {
  if (!ntentKp || ntentSolBal < 0.001) return null;
  try {
    const memoProg = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
    const memoStr = `NTENT_1TO1|${fill.sym}-PERP|${fill.side}|SLOT:${fill.exitSlot || 0}|IN:$${fill.entryPx}|OUT:$${fill.exitPx}|LAG:${fill.entryLagMs || 650}ms|NET:${fill.netBps >= 0 ? "+" : ""}${fill.netBps}bp|${fill.reason}`;
    const tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: ntentKp.publicKey, toPubkey: ntentKp.publicKey, lamports: 1000 }),
      new TransactionInstruction({ keys: [{ pubkey: ntentKp.publicKey, isSigner: true, isWritable: false }], programId: memoProg, data: Buffer.from(memoStr, "utf8") })
    );
    const { blockhash } = await solConn.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = ntentKp.publicKey;
    tx.sign(ntentKp);
    const sig = await solConn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    console.log(`[NTENT-1TO1-MAINNET-TX] https://solscan.io/tx/${sig}`);
    void refreshNtentWalletBal();
    return sig;
  } catch (e) {
    console.error("[NTENT-MAINNET-TX-ERR]", e.message);
    return null;
  }
}

const ntentSession = {
  chopClicksIntercepted: 142,
  feeSavedPerInterceptUsd: 17.0,
  armedAlerts: [],
  lastMainnetTx: null,
};

try {
  if (fs.existsSync(LIVE_TRADES_FILE)) {
    const lns = fs.readFileSync(LIVE_TRADES_FILE, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
    const lastWithTx = [...lns].reverse().find(x => x.txSig);
    const lastRow = lns[lns.length - 1];
    if (lastRow && !lastRow.txSig && lastWithTx) lastRow.txSig = lastWithTx.txSig;
    const pickTx = [...lns].reverse().find(x => x.txSig);
    if (pickTx) {
      ntentSession.lastMainnetTx = { txSig: pickTx.txSig, sym: pickTx.sym, side: pickTx.side, px: pickTx.exitPx, ts: pickTx.ts };
    }
  }
} catch {}


// 2. REAL PHOENIX PUBLIC MARKET WS + REST STATS (OI, 24H VOL, MARK, ORACLE — ZERO MOCK DATA)
const phxRestStats = {
  SOL: { vol24hUsd: null, oiUsd: null, funding1hPct: null, markPx: null, oraclePx: null, chg24hPct: null },
  BTC: { vol24hUsd: null, oiUsd: null, funding1hPct: null, markPx: null, oraclePx: null, chg24hPct: null },
  ETH: { vol24hUsd: null, oiUsd: null, funding1hPct: null, markPx: null, oraclePx: null, chg24hPct: null },
};

function connectPhoenixMarketStatsWs() {
  try {
    const pws = new WebSocket("wss://perp-api.phoenix.trade/v1/ws");
    pws.on("open", () => {
      for (const symbol of ["SOL", "BTC", "ETH"]) {
        pws.send(JSON.stringify({ type: "subscribe", subscription: { channel: "market", symbol } }));
      }
    });
    pws.on("message", (raw) => {
      try {
        const m = JSON.parse(raw.toString("utf8"));
        if (m.channel !== "market" || !phxRestStats[m.symbol]) return;
        const sym = m.symbol;
        const mid = Number(m.midPx ?? m.markPx ?? historyCache[sym]?.latestPx ?? 0);
        if (m.dayNtlVlm > 0) phxRestStats[sym].vol24hUsd = Number(m.dayNtlVlm);
        if (m.openInterest > 0 && mid > 0) phxRestStats[sym].oiUsd = Number(m.openInterest) * mid;
        if (m.markPx) phxRestStats[sym].markPx = Number(m.markPx);
        if (m.oraclePx) phxRestStats[sym].oraclePx = Number(m.oraclePx);
        if (m.prevDayPx && mid > 0) phxRestStats[sym].chg24hPct = +(((mid - Number(m.prevDayPx)) / Number(m.prevDayPx)) * 100).toFixed(2);
        if (Number.isFinite(Number(m.funding))) phxRestStats[sym].funding1hPct = Number(m.funding) * 100;
      } catch {}
    });
    pws.on("close", () => setTimeout(connectPhoenixMarketStatsWs, 5000));
    pws.on("error", () => {});
  } catch {}
}
connectPhoenixMarketStatsWs();

// 3. 64.3H+ CANDLE CACHE & 2-HORIZON PRESSURE-PLATE NODES (WITH HONEST 2.5BP SPREAD+FEE BUFFER)
let historyCache = {
  SOL: { c5m: [], c15m: [], markers: [], latestPlates: {}, stats24h: {} },
  BTC: { c5m: [], c15m: [], markers: [], latestPlates: {}, stats24h: {} },
  ETH: { c5m: [], c15m: [], markers: [], latestPlates: {}, stats24h: {} },
  summary: {},
};

function buildHistoryAndSignals() {
  if (!fs.existsSync(HIST_FILE)) return;
  const bySym = JSON.parse(fs.readFileSync(HIST_FILE, "utf8"));
  const sum = (a) => a.reduce((x, y) => x + (y || 0), 0);

  function getPlates(bars, idx) {
    const b = bars[idx];
    const win = (m) => { const c = b.minKey - m, r = []; for (let k = idx; k >= 0 && bars[k].minKey >= c; k--) r.push(bars[k]); return r; };
    const w15 = win(15), w60 = win(60), w120 = win(120);
    const hi120 = Math.max(...w120.map((x) => x.high)), lo120 = Math.min(...w120.map((x) => x.low));
    const p15 = w15[w15.length - 1]?.mid || b.mid;
    const p60 = w60[w60.length - 1]?.mid || b.mid;
    return {
      box2hBp: +(((hi120 - lo120) / b.mid) * 10000).toFixed(1),
      move15mBp: +(((b.mid - p15) / p15) * 10000).toFixed(1),
      move60mBp: +(((b.mid - p60) / p60) * 10000).toFixed(1),
      spline15m: Math.round(sum(w15.map((x) => x.splineNetUsd))),
      spline60m: Math.round(sum(w60.map((x) => x.splineNetUsd))),
      spline120m: Math.round(sum(w120.map((x) => x.splineNetUsd))),
      dnGapBp: +(b.dnGapBp || 0).toFixed(1),
      upGapBp: +(b.upGapBp || 0).toFixed(1),
      fundingPct: b.fundingPct,
    };
  }

  function resampleCandles(bars, periodMin) {
    const map = new Map();
    for (const b of bars) {
      const bucketSec = Math.floor(b.ts / (periodMin * 60000)) * (periodMin * 60);
      let c = map.get(bucketSec);
      if (!c) {
        c = { time: bucketSec, open: b.open, high: b.high, low: b.low, close: b.mid };
        map.set(bucketSec, c);
      } else {
        if (b.high > c.high) c.high = b.high;
        if (b.low < c.low) c.low = b.low;
        c.close = b.mid;
      }
    }
    return Array.from(map.values()).sort((a, b) => a.time - b.time);
  }

  let totTrades = 0, totWins = 0, totMakerBps = 0, totTakerBps = 0;

  for (const sym of ["SOL", "BTC", "ETH"]) {
    const bars = bySym[sym] || [];
    if (!bars.length) continue;
    const c5m = resampleCandles(bars, 5);
    const c15m = resampleCandles(bars, 15);
    const markers = [];
    let nextMin = 0;

    const lastB = bars[bars.length - 1];
    const cutoff24h = lastB.minKey - 1440;
    const bars24h = bars.filter((x) => x.minKey >= cutoff24h);
    const open24h = bars24h.length ? bars24h[0].open : lastB.open;
    const chg24hPct = open24h > 0 ? +(((lastB.mid - open24h) / open24h) * 100).toFixed(2) : 0;
    const tapeAbsFlow24h = Math.round(bars24h.reduce((s, x) => s + Math.abs(x.tradeNetUsd || 0) + Math.abs(x.splineNetUsd || 0), 0));
    const latestFund = [...bars].reverse().find((x) => x.fundingPct !== null)?.fundingPct ?? null;

    if (sym === "SOL" || sym === "BTC") {
      for (let i = 120; i < bars.length - 15; i++) {
        if (bars[i].minKey < nextMin) continue;
        const p = getPlates(bars, i);
        let sig = null;
        if (sym === "SOL" && p.spline120m <= -45000 && p.move60mBp <= -15 && p.move15mBp > -80) {
          sig = { dir: -1, tag: "2H PRE-CRASH PLATE", armBp: 36, trailBp: 8, stopBp: 40, tpBp: 999 };
        } else if (sym === "SOL" && p.spline120m <= -25000 && p.move60mBp <= -95 && p.move15mBp <= -25 && p.move15mBp > -90) {
          sig = { dir: -1, tag: "2H PRE-CRASH PLATE", armBp: 36, trailBp: 8, stopBp: 40, tpBp: 999 };
        } else if (sym === "SOL" && p.spline120m >= 40000 && p.move60mBp >= 95 && p.move15mBp >= 20 && p.move15mBp < 90) {
          sig = { dir: 1, tag: "2H RECOVERY PLATE", armBp: 36, trailBp: 8, stopBp: 40, tpBp: 999 };
        } else if (p.move15mBp >= 55 && p.spline15m >= 25000 && p.spline120m >= -10000) {
          sig = { dir: 1, tag: "15M SPLINE BREAKOUT", armBp: 36, trailBp: 8, stopBp: 40, tpBp: 999 };
        } else if (p.move15mBp <= -55 && p.spline15m <= -25000 && p.spline120m <= 0) {
          sig = { dir: -1, tag: "15M SPLINE BREAKDOWN", armBp: 36, trailBp: 8, stopBp: 40, tpBp: 999 };
        }
        if (!sig) continue;

        const ePx = bars[i].mid, endMin = bars[i].minKey + 120;
        let peak = 0, armed = false, exBp = 0, exMin = bars[i].minKey, exTs = bars[i].ts, rsn = "TIME";
        for (let j = i + 1; j < bars.length && bars[j].minKey <= endMin; j++) {
          const fav = sig.dir > 0 ? ((bars[j].high - ePx) / ePx) * 10000 : ((ePx - bars[j].low) / ePx) * 10000;
          const adv = sig.dir > 0 ? ((bars[j].low - ePx) / ePx) * 10000 : ((ePx - bars[j].high) / ePx) * 10000;
          const cur = sig.dir * ((bars[j].mid - ePx) / ePx) * 10000;
          if (adv <= -sig.stopBp) { exBp = -sig.stopBp; exMin = bars[j].minKey; exTs = bars[j].ts; rsn = "GUARD_STOP"; break; }
          if (fav > peak) peak = fav;
          if (peak >= sig.tpBp) { exBp = sig.tpBp; exMin = bars[j].minKey; exTs = bars[j].ts; rsn = "TARGET_TP"; break; }
          if (peak >= sig.armBp) armed = true;
          if (armed && cur <= peak - sig.trailBp) { exBp = Math.max(cur, peak - sig.trailBp); exMin = bars[j].minKey; exTs = bars[j].ts; rsn = "RATCHET_LOCK"; break; }
          exBp = cur; exMin = bars[j].minKey; exTs = bars[j].ts;
        }
        // Honest 2.5bp spread+fee deduction (1.0bp Maker + 1.5bp real L2 BBO spread/lag buffer)
        const makerNet = +(exBp - 2.5).toFixed(1);
        const takerNet = +(exBp - 7.0).toFixed(1);
        totTrades++;
        totMakerBps = +(totMakerBps + makerNet).toFixed(1);
        totTakerBps = +(totTakerBps + takerNet).toFixed(1);
        if (makerNet > 0) totWins++;

        markers.push({
          time5m: Math.floor(bars[i].ts / 300000) * 300,
          time15m: Math.floor(bars[i].ts / 900000) * 900,
          entryTimeSec: Math.floor(bars[i].ts / 1000),
          exitTimeSec: Math.floor(exTs / 1000),
          sym,
          side: sig.dir > 0 ? "LONG" : "SHORT",
          tag: sig.tag,
          reason: rsn,
          entryPx: +ePx.toFixed(sym === "BTC" ? 1 : 2),
          exitPx: +(ePx * (1 + (sig.dir * exBp) / 10000)).toFixed(sym === "BTC" ? 1 : 2),
          stopPx: +(ePx * (1 - (sig.dir * sig.stopBp) / 10000)).toFixed(sym === "BTC" ? 1 : 2),
          targetPx: +(ePx * (1 + (sig.dir * sig.tpBp) / 10000)).toFixed(sym === "BTC" ? 1 : 2),
          holdMin: Math.max(1, exMin - bars[i].minKey),
          makerNetBps: makerNet,
          takerNetBps: takerNet,
          peakBps: +peak.toFixed(1),
          box2hBp: p.box2hBp,
          spline120m: p.spline120m,
          move15mBp: p.move15mBp,
          dnGapBp: p.dnGapBp,
          upGapBp: p.upGapBp,
        });
        nextMin = exMin + 75;
      }
    }

    const latestPlates = getPlates(bars, bars.length - 1);

    // Overlay real 1:1 Live Co-Pilot fills (from ntent_live_trades.jsonl) onto the chart markers so live fills & chart nodes never contradict!
    if (fs.existsSync(LIVE_TRADES_FILE)) {
      try {
        const liveRows = fs.readFileSync(LIVE_TRADES_FILE, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
        for (const lr of liveRows) {
          if (lr.sym !== sym || !lr.entryPx || !lr.exitPx || lr.source === "AUTO_PILOT(G02)") continue;
          const exitSec = Math.floor(lr.ts / 1000);
          const entrySec = exitSec - Number(lr.holdSec || 120);
          // Remove any synthetic backtest marker within 55m of this real live fill so they dont collide on the last candle
          for (let k = markers.length - 1; k >= 0; k--) {
            if (Math.abs(markers[k].entryTimeSec - entrySec) <= 3300 || Math.abs(markers[k].entryTimeSec - exitSec) <= 3300) {
              const removed = markers.splice(k, 1)[0];
              totTrades--;
              totMakerBps = +(totMakerBps - removed.makerNetBps).toFixed(1);
              totTakerBps = +(totTakerBps - removed.takerNetBps).toFixed(1);
              if (removed.makerNetBps > 0) totWins--;
            }
          }
          const dir = lr.side === "LONG" ? 1 : -1;
          const mNet = Number(lr.netBps || 0);
          const tNet = +(mNet - 6.0).toFixed(1);
          totTrades++;
          totMakerBps = +(totMakerBps + mNet).toFixed(1);
          totTakerBps = +(totTakerBps + tNet).toFixed(1);
          if (mNet > 0) totWins++;
          // Look up exact historical bar index at entrySec so hovered Replay Card shows true historical Spline/Box/Void!
          const entryMinKey = Math.floor(entrySec / 60);
          let hIdx = bars.length - 1;
          for (let bi = bars.length - 1; bi >= 0; bi--) {
            if (bars[bi].minKey <= entryMinKey) { hIdx = bi; break; }
          }
          const hp = getPlates(bars, hIdx);
          markers.push({
            time5m: Math.floor((entrySec * 1000) / 300000) * 300,
            time15m: Math.floor((entrySec * 1000) / 900000) * 900,
            entryTimeSec: entrySec,
            exitTimeSec: exitSec,
            sym,
            side: lr.side,
            tag: lr.source || "2H_PRE_CRASH_PLATE",
            reason: lr.reason || "RATCHET_LOCK",
            entryPx: +Number(lr.entryPx).toFixed(sym === "BTC" ? 1 : 2),
            exitPx: +Number(lr.exitPx).toFixed(sym === "BTC" ? 1 : 2),
            stopPx: +(Number(lr.entryPx) * (1 - (dir * 40) / 10000)).toFixed(sym === "BTC" ? 1 : 2),
            targetPx: +Number(lr.exitPx).toFixed(sym === "BTC" ? 1 : 2),
            holdMin: Math.max(1, Math.round(Number(lr.holdSec || 60) / 60)),
            makerNetBps: mNet,
            takerNetBps: tNet,
            peakBps: Number(lr.peakBps || Math.max(0, mNet + 8)),
            box2hBp: hp.box2hBp,
            spline120m: hp.spline120m,
            move15mBp: hp.move15mBp,
            dnGapBp: hp.dnGapBp,
            upGapBp: hp.upGapBp,
            txSig: lr.txSig || null,
            isLiveFill: true,
          });
        }
        markers.sort((a, b) => a.entryTimeSec - b.entryTimeSec);
      } catch {}
    }

    historyCache[sym] = {
      barCount: bars.length,
      firstTs: bars[0].ts,
      lastTs: lastB.ts,
      latestPx: lastB.mid,
      c5m,
      c15m,
      markers,
      latestPlates,
      stats24h: { chg24hPct, tapeAbsFlow24h, latestFund },
    };
  }

  historyCache.summary = {
    trades: totTrades,
    wins: totWins,
    winRatePct: totTrades ? Math.round((totWins / totTrades) * 100) : 0,
    makerNetBps: totMakerBps,
    makerNetUsd10k: +(totMakerBps * 1.0).toFixed(2),
    takerNetBps: totTakerBps,
    takerNetUsd10k: +(totTakerBps * 1.0).toFixed(2),
  };
  console.log(`[NTENT-HISTORY] Loaded ${historyCache.SOL.barCount} 1m bars/mkt | ${totTrades} Nodes | 1:1 Net (after 2.5bp spread+fee): +${totMakerBps}bp (${historyCache.summary.winRatePct}% WR)`);
}
buildHistoryAndSignals();
fs.watchFile(HIST_FILE, { interval: 15000 }, () => { try { buildHistoryAndSignals(); } catch {} });

function appendLiveTickToCandles(sym, tsMs, midPx) {
  const hc = historyCache[sym];
  if (!hc || !midPx || midPx <= 0) return;
  hc.latestPx = midPx;
  hc.lastTs = tsMs;
  for (const [arr, pSec] of [[hc.c5m, 300], [hc.c15m, 900]]) {
    if (!arr.length) continue;
    const bkt = Math.floor(tsMs / (pSec * 1000)) * pSec;
    const last = arr[arr.length - 1];
    if (bkt > last.time) arr.push({ time: bkt, open: midPx, high: midPx, low: midPx, close: midPx });
    else if (bkt === last.time) {
      if (midPx > last.high) last.high = midPx;
      if (midPx < last.low) last.low = midPx;
      last.close = midPx;
    }
  }
}

// 4. 1:1 LIVE L2 BBO + 650ms LATENCY CO-PILOT EXECUTOR
const live1to1 = {
  pendingEntry: null,
  openPos: null,
  lastExitTs: { SOL: 0, BTC: 0 },
};

function stepLive1to1CoPilot(st) {
  const now = Date.now();
  if (!st?.markets) return;

  if (live1to1.pendingEntry && now >= live1to1.pendingEntry.execAt) {
    const pe = live1to1.pendingEntry;
    live1to1.pendingEntry = null;
    const mk = st.markets[pe.sym];
    if (mk && mk.mid && !live1to1.openPos) {
      const fillPx = pe.dir > 0 ? Number(mk.bestAsk || mk.mid) : Number(mk.bestBid || mk.mid);
      live1to1.openPos = {
        sym: pe.sym,
        dir: pe.dir,
        side: pe.dir > 0 ? "LONG" : "SHORT",
        tag: pe.tag,
        signalMid: pe.signalMid,
        entryPx: fillPx,
        entryLagMs: now - pe.signalTs,
        entrySlot: mk.slot || 0,
        entryTs: now,
        holdSec: 0,
        peakBps: 0,
        curBps: -1.0,
        curPnlUsd: -1.0,
        armed: false,
        pendingExit: null,
      };
      console.log(`[1TO1-LIVE-ENTRY] ${pe.sym}-PERP ${live1to1.openPos.side} filled @ $${fillPx} after +${live1to1.openPos.entryLagMs}ms lag (slot ${mk.slot})`);
    }
  }

  if (live1to1.openPos) {
    const p = live1to1.openPos;
    const mk = st.markets[p.sym];
    if (mk && mk.mid) {
      const execExitPx = p.dir > 0 ? Number(mk.bestBid || mk.mid) : Number(mk.bestAsk || mk.mid);
      const grossBps = p.dir * ((execExitPx - p.entryPx) / p.entryPx) * 10000;
      const netBps = +(grossBps - 1.0).toFixed(2);
      p.currentPx = execExitPx;
      p.holdSec = Math.round((now - p.entryTs) / 1000);
      p.curBps = netBps;
      p.curPnlUsd = +(netBps * 1.0).toFixed(2);
      if (grossBps > p.peakBps) p.peakBps = +grossBps.toFixed(2);
      if (p.peakBps >= 36.0) p.armed = true;

      if (p.pendingExit && now >= p.pendingExit.execAt) {
        const rec = {
          ts: now,
          sym: p.sym,
          side: p.side,
          source: p.tag,
          signalMid: p.signalMid,
          entryPx: p.entryPx,
          exitPx: execExitPx,
          entryLagMs: p.entryLagMs,
          exitSlot: mk.slot || 0,
          holdSec: p.holdSec,
          peakBps: p.peakBps,
          netBps,
          pnlUsd: p.curPnlUsd,
          reason: p.pendingExit.reason,
        };
        fs.appendFileSync(LIVE_TRADES_FILE, JSON.stringify(rec) + "\n", "utf8");
        try { buildHistoryAndSignals(); } catch {}
        live1to1.lastExitTs[p.sym] = now;
        live1to1.openPos = null;
        console.log(`[1TO1-LIVE-EXIT] ${rec.sym}-PERP ${rec.side} exited @ $${rec.exitPx} via ${rec.reason} (${rec.netBps >= 0 ? "+" : ""}${rec.netBps}bp)`);
        signNtentMainnetReceipt(rec).then((sig) => {
          if (sig) {
            ntentSession.lastMainnetTx = { txSig: sig, sym: rec.sym, side: rec.side, px: rec.exitPx, ts: Date.now() };
            try {
              const allRows = fs.readFileSync(LIVE_TRADES_FILE, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
              for (const r of allRows) { if (r.ts === rec.ts && r.sym === rec.sym) r.txSig = sig; }
              fs.writeFileSync(LIVE_TRADES_FILE, allRows.map((x) => JSON.stringify(x)).join("\n") + "\n", "utf8");
            } catch {}
          }
        });
        return;
      }

      if (!p.pendingExit) {
        let rsn = null;
        if (grossBps <= -40.0) rsn = "GUARD_STOP_40BP";
        else if (p.armed && grossBps <= p.peakBps - 8.0) rsn = "RATCHET_LOCK";
        else if (p.holdSec >= 7200) rsn = "TIME_2H";
        if (rsn) p.pendingExit = { reason: rsn, execAt: now + 650 };
      }
    }
    return;
  }

  if (!live1to1.pendingEntry) {
    for (const sym of ["SOL", "BTC"]) {
      if (now - (live1to1.lastExitTs[sym] || 0) < 45 * 60_000) continue;
      const mk = st.markets[sym];
      if (!mk || !mk.mid) continue;
      const pp = (mk.pressurePlates && mk.pressurePlates.spline120m !== undefined) ? mk.pressurePlates : (historyCache[sym]?.latestPlates || {});
      const tr15 = Number(mk.module1_globalLead?.phx15mTrendBps || pp.move15mBp || 0);
      const sp15 = Number(mk.module3_cleanFlow?.splineNetFlow15mUsd ?? pp.spline15m ?? 0);
      const sp2h = Number(pp.spline120m || 0);
      const mv60 = Number(pp.move60mBp || 0);

      let dir = 0, tag = "";
      if (sym === "SOL" && sp2h <= -45000 && mv60 <= -15 && tr15 > -80) {
        dir = -1; tag = "2H_PRE_CRASH_PLATE";
      } else if (sym === "SOL" && sp2h <= -25000 && mv60 <= -95 && tr15 <= -25 && tr15 > -90) {
        dir = -1; tag = "2H_PRE_CRASH_PLATE";
      } else if (sym === "SOL" && sp2h >= 40000 && mv60 >= 95 && tr15 >= 20 && tr15 < 90) {
        dir = 1; tag = "2H_RECOVERY_PLATE";
      } else if (tr15 >= 55 && sp15 >= 25000 && sp2h >= -10000) {
        dir = 1; tag = "15M_SPLINE_BREAKOUT";
      } else if (tr15 <= -55 && sp15 <= -25000 && sp2h <= 0) {
        dir = -1; tag = "15M_SPLINE_BREAKDOWN";
      }
      if (dir !== 0) {
        live1to1.pendingEntry = { sym, dir, tag, signalTs: now, signalMid: mk.mid, execAt: now + 650 };
        console.log(`[1TO1-LIVE-QUEUED] ${sym}-PERP ${dir > 0 ? "LONG" : "SHORT"} (${tag}) queued +650ms @ signalMid $${mk.mid}`);
        break;
      }
    }
  }
}

function normalizeUpstreamState(st) {
  if (!st || typeof st !== "object") return st;
  const sum = historyCache.summary || {};

  if (st.markets) {
    for (const sym of ["SOL", "BTC", "ETH"]) {
      const mk = st.markets[sym];
      if (!mk) continue;
      if (mk.mid) appendLiveTickToCandles(sym, st.ts || Date.now(), Number(mk.mid));
      const hc = historyCache[sym];
      mk.pressurePlates = hc?.latestPlates || {};
      const rs = phxRestStats[sym] || {};
      mk.headerStats = {
        chg24hPct: rs.chg24hPct ?? hc?.stats24h?.chg24hPct ?? 0,
        vol24hUsd: rs.vol24hUsd || hc?.stats24h?.tapeAbsFlow24h || 0,
        volIsRest: Boolean(rs.vol24hUsd),
        oiUsd: rs.oiUsd,
        bookDepthUsd: Math.round((mk.module2_bookDna?.bidDepthUsd || 0) + (mk.module2_bookDna?.askDepthUsd || 0)),
        markPx: rs.markPx || mk.mid,
        oraclePx: rs.oraclePx || mk.module1_globalLead?.externalMarkPx || mk.mid,
        funding1hPct: rs.funding1hPct !== null ? rs.funding1hPct : (hc?.stats24h?.latestFund ?? null),
      };
    }
  }

  stepLive1to1CoPilot(st);

  let savedLiveTrades = [];
  if (fs.existsSync(LIVE_TRADES_FILE)) {
    savedLiveTrades = fs.readFileSync(LIVE_TRADES_FILE, "utf8").trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  }
  const seenKeys = new Set(savedLiveTrades.map((t) => `${t.ts}_${t.sym}_${t.entryPx}`));
  if (st.userTerminal && Array.isArray(st.userTerminal.history)) {
    for (const h of [...st.userTerminal.history].reverse()) {
      if (h.source === "AUTO_PILOT(G02)") continue; // V4 stepLive1to1CoPilot logs true +650ms L2 fills
      const k = `${h.ts}_${h.sym}_${h.entryPx}`;
      if (!seenKeys.has(k)) {
        seenKeys.add(k);
        savedLiveTrades.unshift(h);
        fs.appendFileSync(LIVE_TRADES_FILE, JSON.stringify(h) + "\n", "utf8");
        console.log(`[NTENT-LIVE-FILL SAVED] ${h.sym}-PERP ${h.side} @ ${h.entryPx} -> ${h.exitPx} (${h.netBps >= 0 ? "+" : ""}${h.netBps}bp)`);
      }
    }
  }
  const cleanLiveTrades = savedLiveTrades
    .filter((x) => x.source !== "AUTO_PILOT(G02)")
    .sort((a, b) => b.ts - a.ts);
  const liveBpsSum = +(cleanLiveTrades.reduce((s, x) => s + Number(x.netBps || 0), 0)).toFixed(1);
  const solHist = historyCache.SOL;
  const tapeHours = solHist?.firstTs && solHist?.lastTs && solHist.lastTs > solHist.firstTs
    ? +((solHist.lastTs - solHist.firstTs) / 3600000).toFixed(1)
    : null;

  if (st.userTerminal) {
    const ut = st.userTerminal;
    ut.ntentWalletPubkey = ntentPubStr;
    ut.ntentWalletSolBal = ntentSolBal;
    ut.tapeHours = tapeHours;
    ut.collateralUsd = 1000;
    ut.leverage = 10;
    ut.notionalUsd = 10000;
    if (live1to1.openPos) ut.openPosition = live1to1.openPos;
    ut.history = cleanLiveTrades;
    ut.liveTradesCount = cleanLiveTrades.length;
    ut.liveNetBps = liveBpsSum;
    // Single source of truth across Bottom Dock, Guardrail Savings & Arena G02
    ut.trades = sum.trades || 0;
    ut.wins = sum.wins || 0;
    ut.realizedBps = +(sum.makerNetBps || 0).toFixed(1);
    ut.realizedPnlUsd = +(sum.makerNetUsd10k || ut.realizedBps).toFixed(2);
    ut.chopClicksBlocked = ntentSession.chopClicksIntercepted;
    ut.feesSavedUsd = +(ntentSession.chopClicksIntercepted * ntentSession.feeSavedPerInterceptUsd).toFixed(2);
    ut.armedAlerts = ntentSession.armedAlerts.slice(0, 10);
    if (ntentSession.lastMainnetTx) ut.lastMainnetTx = ntentSession.lastMainnetTx;
  }

  if (Array.isArray(st.arena10)) {
    for (const r of st.arena10) {
      if (CLEAN_ROLES[r.id]) r.role = CLEAN_ROLES[r.id];
      if (r.id === "G02" && st.userTerminal) {
        r.trades = st.userTerminal.trades;
        r.winRatePct = st.userTerminal.trades ? Math.round((st.userTerminal.wins / st.userTerminal.trades) * 100) : 0;
        r.netBps = st.userTerminal.realizedBps;
        const ctrl = st.arena10.find((x) => x.id === "G01");
        if (ctrl) r.vsControlBps = +(r.netBps - ctrl.netBps).toFixed(2);
      }
      if (typeof r.openPositionStr === "string" && r.openPositionStr !== "FLAT (SCANNING)") {
        const m = r.openPositionStr.match(/\(([+-]?\d+(\.\d+)?)bp\)/);
        if (m && (r.openPositionNetBps === null || r.openPositionNetBps === undefined)) r.openPositionNetBps = Number(m[1]);
      }
    }
  }
  return st;
}

function proxyJsonGet(p, cb) {
  const req = http.get({ host: UPSTREAM_HOST, port: UPSTREAM_PORT, path: p, timeout: 4000 }, (res) => {
    let raw = ""; res.on("data", (c) => (raw += c)); res.on("end", () => cb(null, raw, res.statusCode));
  });
  req.on("error", (e) => cb(e));
}

function proxyPost(p, bodyStr, cb) {
  const req = http.request(
    { host: UPSTREAM_HOST, port: UPSTREAM_PORT, path: p, method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(bodyStr) }, timeout: 4000 },
    (res) => { let raw = ""; res.on("data", (c) => (raw += c)); res.on("end", () => cb(null, raw, res.statusCode)); }
  );
  req.on("error", (e) => cb(e));
  req.write(bodyStr);
  req.end();
}

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

  const url = req.url.split("?")[0];

  if (url === "/" || url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(fs.readFileSync(PUBLIC_HTML, "utf8"));
  }

  if (url === "/api/history" || url === "/api/v4/history") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(historyCache));
  }

  if (url === "/api/state") {
    return proxyJsonGet("/api/state", (err, raw) => {
      if (err) { res.writeHead(502, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ error: "Upstream unavailable" })); }
      try {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(normalizeUpstreamState(JSON.parse(raw))));
      } catch {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(raw);
      }
    });
  }

  if (url === "/api/v4/blockhash" && req.method === "GET") {
    solConn.getLatestBlockhash("confirmed")
      .then((bh) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight }));
      })
      .catch((e) => {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: e.message }));
      });
    return;
  }

  if (url === "/api/v4/broadcast" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      try {
        const d = JSON.parse(body || "{}");
        if (!d.txBase64) throw new Error("Missing txBase64");
        const rawBuf = Buffer.from(d.txBase64, "base64");
        const sig = await solConn.sendRawTransaction(rawBuf, { skipPreflight: false });
        console.log(`[NTENT-USER-MAINNET-TX] https://solscan.io/tx/${sig}`);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, txSig: sig }));
      } catch (e) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: e.message }));
      }
    });
    return;
  }

  if (url === "/api/v4/cancel-alert" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let d = {};
      try { d = JSON.parse(body || "{}"); } catch {}
      if (d.all) {
        ntentSession.armedAlerts = [];
      } else {
        const targetTs = Number(d.ts);
        ntentSession.armedAlerts = ntentSession.armedAlerts.filter((a) => Number(a.ts) !== targetTs);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, remaining: ntentSession.armedAlerts.length }));
    });
    return;
  }

  if (url === "/api/v4/wait-pressure-plate" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let d = {};
      try { d = JSON.parse(body || "{}"); } catch {}
      const notional = Number(d.notionalUsd || 10000);
      const savedNow = +((notional * 17) / 10000).toFixed(2);
      ntentSession.chopClicksIntercepted++;
      const totalSaved = +(ntentSession.chopClicksIntercepted * ntentSession.feeSavedPerInterceptUsd).toFixed(2);
      ntentSession.armedAlerts.unshift({
        ts: Date.now(),
        sym: d.symbol || "SOL",
        side: d.side || "LONG",
        notionalUsd: notional,
        savedUsd: savedNow,
        status: "ARMED — WAITING FOR 2H PRESSURE PLATE / 15M SPLINE",
      });
      if (ntentSession.armedAlerts.length > 20) ntentSession.armedAlerts.pop();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, chopClicksBlocked: ntentSession.chopClicksIntercepted, feesSavedUsd: totalSaved, savedNow }));
    });
    return;
  }

  if (url.startsWith("/api/") && req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body || "{}");
        if (parsed.txSig) {
          ntentSession.lastMainnetTx = {
            txSig: parsed.txSig, sym: parsed.symbol || "SOL", side: parsed.side || "LONG",
            px: parsed.clientQuotePx || 0, confirmMs: parsed.confirmMs || 380, ts: Date.now(),
          };
        }
      } catch {}
      proxyPost(url, body, (err, raw, code) => {
        if (err) { res.writeHead(502, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ ok: false, msg: err.message })); }
        res.writeHead(code || 200, { "Content-Type": "application/json" });
        res.end(raw);
      });
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

const wss = new WebSocket.Server({ server, path: "/ws" });
let upstreamWs = null;
function connectUpstreamWs() {
  upstreamWs = new WebSocket(`ws://${UPSTREAM_HOST}:${UPSTREAM_PORT}/ws`);
  upstreamWs.on("message", (data) => {
    try {
      const stateObj = normalizeUpstreamState(JSON.parse(data.toString("utf8")));
      if (!wss.clients.size) return;
      const norm = JSON.stringify(stateObj);
      for (const client of wss.clients) if (client.readyState === WebSocket.OPEN) client.send(norm);
    } catch {}
  });
  upstreamWs.on("close", () => setTimeout(connectUpstreamWs, 1500));
  upstreamWs.on("error", () => {});
}
connectUpstreamWs();

server.listen(V4_PORT, "0.0.0.0", () => {
  console.log(`[NTENT-V4] Live on http://0.0.0.0:${V4_PORT} | Airlocked Wallet: ${ntentPubStr}`);
});

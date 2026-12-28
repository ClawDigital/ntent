# NTENT // BY CLAW DIGITAL
**1:1 Order-Flow Intent & Consumer Guardrail Terminal for Phoenix Eternal Perps**

- **Live Demo:** Hosted privately (run locally with `node server-v4.cjs` — reach out for walkthrough access)
- **Track:** Solana Foundation Perps & Prediction Markets Hackathon (Main Track — Phoenix Eternal Perps)
- **License:** MIT (Frontend Cockpit, Consumer Guardrail SDK & On-Chain Receipt Verifier)

---

## Why NTENT Exists: Solving Hollow Margins & 90-Day Retail Churn
Perp exchanges don't have a user acquisition problem—they have a **customer retention** problem. Handing retail traders 10x leverage with a basic candlestick UI and zero order-flow guardrails creates **hollow margins**: within 90 days, traders get chewed up by chop fees, Monday-morning reopen gaps, and L2 air-pocket voids, leaving behind cascading liquidations and gutted Open Interest.

> *"Claw Digital's goal is simple: help everyday consumers navigate the market microstructure happening underneath the chart that nobody shows them. Other terminals look at confirmations or permissions. We read the **intent** of the move—and the **intent behind the permission**."*

---

## Verified 88h+ Continuous 1:1 Mainnet L2 Scoreboard
Audited across **88+ continuous gap-free hours** of 1:1 millisecond-synchronized 4-venue wire tape (`Phoenix Eternal Perps` + `Hyperliquid` + `Coinbase Spot` + `Drift`) crossing real live L2 `bestBid`/`bestAsk` with an honest **`-2.5 bp` L2 spread + fee penalty** on every node:

| Metric | Verified 88h+ Result (`$10,000` Notional · `$1K @ 10x`) |
| :--- | :--- |
| **Pressure-Plate Nodes** | **53 Nodes** (`28 SOL-PERP` + `25 BTC-PERP`) |
| **Win Rate (Maker & Taker)** | **66% Win Rate** |
| **Net Maker PnL (0.5bp Post-Only)** | **`+1,197.3 bp` (`+$1,197.30`)** |
| **Net Taker PnL (3.5bp Taker)** | **`+958.8 bp` (`+$958.80`)** |
| **Zero-Fee Heartbeat Ping Noise Stripped** | **~21.1% of raw Phoenix prints stripped in 0ms** |

---

## Core Architecture & Consumer Guardrails

1. **4-Venue 1:1 Wire & 0ms Ping-Noise Stripper:**
   - Synchronizes `PHX`, `HL`, `CB`, and `DRIFT` on a single clock and strips automated 1-lot zero-fee heartbeat pings at the wire so scoring reflects true institutional **0-Fee Spline Market Maker** flow.
2. **Frosted-Glass `NTENT GUARD` (Guardrails Without Locking the Button):**
   - Instead of locking buttons and driving trigger-happy traders away, clicking into dead chop opens the **Frosted-Glass Intent Friction Gate** (`NTENT GUARD · NO NTENT DETECTED`) showing live 2h Spline flow, nearest L2 Air-Pocket Void (bps), and round-trip fee burn (`$17.00` on `$10K`).
   - Users stay 100% sovereign: **Arm a Maker Pressure-Plate Alert** (and cancel anytime), dismiss with `✕`, or **Override & Execute Anyway**.
3. **Mode 1 Exit Guardrails (`Pre-Void Floor | Climbing-Carabiner Ratchet | Uncapped Runner`):**
   - **Pre-Void Floor (`-40bp`):** Positioned outside normal 15m entry wicks while capping downside before L2 air pockets tear open.
   - **Climbing-Carabiner Ratchet (`Arm +36bp / Trail 8bp`):** Locks profit once expansion engages and trails uncapped runners with zero ceiling—while allowing instant manual panic-exit (**Close**) at any millisecond.
4. **Live `+650ms` L2 Co-Pilot & On-Chain Solana Mainnet Receipts (`MemoSq4g...`):**
   - Crosses real live Phoenix L2 `bestBid` / `bestAsk` after a realistic `+650ms` execution queue and stamps verifiable Solana Mainnet `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` receipts (with Solflare / Phantom browser signing).
5. **Phoenix `Flight` Builder SDK & Isolated Trade-Only Subaccounts (PDA):**
   - Architected for Phoenix Eternal Perps (`EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`) and `Flight` Builder Fee (`F1ightu9cujF...`) using non-custodial, trade-only subaccount PDAs that can manage guardrails and ratchets while never holding withdrawal authority.
   - *US Geo-Compliance & IP Note:* For live hackathon judging, all Phoenix market and L2 feeds operate in public read-only mode while live signing stamps verifiable Solana Mainnet intent receipts. Proprietary multi-horizon Pressure-Plate calibration weights are injected at runtime via private environment configuration.

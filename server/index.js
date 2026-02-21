require("dotenv").config();
const express = require("express");
const jwt = require("jsonwebtoken");
const cors = require("cors");
const TelegramBot = require("node-telegram-bot-api");
const { pool } = require("./db");

const app = express();
app.use(cors());
app.use(express.json());

const PORT = Number(process.env.PORT || 3001);
const BASE_RATE = 100;
const MAX_MULTIPLIER = 15;
const CLAIM_PERIOD_COST = {
  4: 2000,
  8: 10000
};
const MULTIPLIER_UPGRADES = {
  "1.5": 300,
  "2": 800
};
const BOT_TOKEN = process.env.BOT_TOKEN;
const WEBAPP_URL = process.env.WEBAPP_URL;
const BOT_POLLING = process.env.BOT_POLLING !== "false";
console.log("BOT TOKEN:", process.env.BOT_TOKEN);

function requireAuth(req, res, next) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;

  if (!token) {
    return res.status(401).json({ error: "Missing bearer token" });
  }

  try {
    req.jwt = jwt.verify(token, process.env.JWT_SECRET);
    return next();
  } catch (_err) {
    return res.status(401).json({ error: "Invalid token" });
  }
}

async function getUserFromJWT(req) {
  const userId = req.jwt?.sub || req.jwt?.id || req.jwt?.userId;
  if (!userId) {
    return null;
  }

  const { rows } = await pool.query(
    `SELECT id, balance, mining_points, mining_multiplier, claim_period, last_claim,
            mining_boost_percent, referral_boost_percent, streak_boost_percent, is_vip,
            is_premium, telegram_first_seen_at, onboarding_claimed_at
     FROM users
     WHERE id = $1`,
    [userId]
  );

  return rows[0] || null;
}

function calculateRate(user) {
  return (
    BASE_RATE *
    Number(user.mining_multiplier) *
    (1 + Number(user.mining_boost_percent) / 100) *
    (1 + Number(user.referral_boost_percent) / 100) *
    (1 + Number(user.streak_boost_percent) / 100)
  );
}

function estimateTelegramCreatedAtFromId(userId) {
  const checkpoints = [
    { id: 1, date: "2013-08-14" },
    { id: 10000000, date: "2014-06-01" },
    { id: 50000000, date: "2015-05-01" },
    { id: 100000000, date: "2016-01-01" },
    { id: 500000000, date: "2018-01-01" },
    { id: 1000000000, date: "2019-06-01" },
    { id: 2000000000, date: "2021-01-01" },
    { id: 3000000000, date: "2022-01-01" },
    { id: 5000000000, date: "2023-09-01" },
    { id: 7000000000, date: "2024-10-01" },
    { id: 9000000000, date: "2025-09-01" },
    { id: 11000000000, date: "2026-12-01" }
  ];

  const n = Number(userId);
  if (!Number.isFinite(n) || n <= 0) {
    return null;
  }
  if (n <= checkpoints[0].id) {
    return new Date(checkpoints[0].date);
  }

  for (let i = 1; i < checkpoints.length; i++) {
    const left = checkpoints[i - 1];
    const right = checkpoints[i];
    if (n <= right.id) {
      const t = (n - left.id) / (right.id - left.id);
      const leftMs = new Date(left.date).getTime();
      const rightMs = new Date(right.date).getTime();
      return new Date(leftMs + t * (rightMs - leftMs));
    }
  }

  return new Date(checkpoints[checkpoints.length - 1].date);
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

async function getActivityPercent(userId) {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS active_days
     FROM user_checkins
     WHERE user_id = $1
       AND checkin_date >= CURRENT_DATE - INTERVAL '29 days'`,
    [String(userId)]
  );
  const activeDays = Number(rows[0]?.active_days || 0);
  return {
    activeDays,
    activityPercent: Math.min(activeDays * 2, 30)
  };
}

function buildIntroScore(user, activityPercent, jwtPayload) {
  const now = new Date();
  const telegramId =
    jwtPayload?.telegramId ||
    jwtPayload?.telegram_id ||
    jwtPayload?.tg_id ||
    user?.telegram_id ||
    null;
  const estimatedCreatedAt = estimateTelegramCreatedAtFromId(telegramId);
  const ageSourceDate = estimatedCreatedAt || (user.telegram_first_seen_at ? new Date(user.telegram_first_seen_at) : now);
  const ageDays = Math.max(1, Math.floor((now - ageSourceDate) / (1000 * 60 * 60 * 24)));
  const baseReward = ageDays * 20;
  const premiumPercent = user.is_premium ? 20 : 0;
  const multiplier = (1 + premiumPercent / 100) * (1 + activityPercent / 100);
  const finalReward = Math.floor(baseReward * multiplier);

  return {
    ageDays,
    baseReward,
    premiumPercent,
    activityPercent,
    finalReward
  };
}

app.get("/intro/score", requireAuth, async (req, res) => {
  try {
    const user = await getUserFromJWT(req);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    const { activeDays, activityPercent } = await getActivityPercent(user.id);
    const score = buildIntroScore(user, activityPercent, req.jwt);

    return res.json({
      ...score,
      activeDays,
      onboardingClaimed: Boolean(user.onboarding_claimed_at)
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to build intro score", detail: err.message });
  }
});

app.post("/intro/claim", requireAuth, async (req, res) => {
  try {
    const user = await getUserFromJWT(req);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (user.onboarding_claimed_at) {
      return res.status(400).json({ error: "Onboarding reward already claimed" });
    }

    const { activityPercent } = await getActivityPercent(user.id);
    const score = buildIntroScore(user, activityPercent, req.jwt);

    await pool.query(
      `UPDATE users
       SET balance = balance + $1,
           onboarding_claimed_at = NOW()
       WHERE id = $2`,
      [score.finalReward, user.id]
    );

    return res.json({ success: true, claimed: score.finalReward });
  } catch (err) {
    return res.status(500).json({ error: "Failed to claim intro reward", detail: err.message });
  }
});

app.get("/checkin/month", requireAuth, async (req, res) => {
  try {
    const user = await getUserFromJWT(req);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    const month = String(req.query.month || "");
    const currentMonth = new Date().toISOString().slice(0, 7);
    const monthKey = /^\d{4}-\d{2}$/.test(month) ? month : currentMonth;

    const { rows } = await pool.query(
      `SELECT EXTRACT(DAY FROM checkin_date)::int AS day
       FROM user_checkins
       WHERE user_id = $1
         AND TO_CHAR(checkin_date, 'YYYY-MM') = $2
       ORDER BY checkin_date`,
      [String(user.id), monthKey]
    );

    return res.json({
      monthKey,
      claimedDays: rows.map(r => Number(r.day))
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to load check-ins", detail: err.message });
  }
});

app.post("/checkin/claim", requireAuth, async (req, res) => {
  try {
    const user = await getUserFromJWT(req);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    const { rowCount } = await pool.query(
      `INSERT INTO user_checkins (user_id, checkin_date)
       VALUES ($1, CURRENT_DATE)
       ON CONFLICT (user_id, checkin_date) DO NOTHING`,
      [String(user.id)]
    );

    const claimed = rowCount > 0;
    if (claimed) {
      await pool.query(
        `UPDATE users
         SET streak_boost_percent = LEAST(streak_boost_percent + 1, 30)
         WHERE id = $1`,
        [user.id]
      );
    }

    return res.json({ success: true, claimed });
  } catch (err) {
    return res.status(500).json({ error: "Failed to claim check-in", detail: err.message });
  }
});

app.get("/me", requireAuth, async (req, res) => {
  try {
    const user = await getUserFromJWT(req);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    return res.json({
      id: user.id,
      balance: Number(user.balance || 0),
      miningPoints: Number(user.mining_points || 0),
      miningMultiplier: Number(user.mining_multiplier || 1),
      claimPeriod: Number(user.claim_period || 1),
      lastClaim: user.last_claim,
      miningBoostPercent: Number(user.mining_boost_percent || 0),
      referralBoostPercent: Number(user.referral_boost_percent || 0),
      streakBoostPercent: Number(user.streak_boost_percent || 0),
      currentRate: calculateRate(user)
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to load profile", detail: err.message });
  }
});

app.get("/leaderboard", async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, balance
       FROM users
       ORDER BY balance DESC
       LIMIT 50`
    );

    return res.json({
      leaders: rows.map((row, idx) => ({
        rank: idx + 1,
        label: `User ${row.id}`,
        balance: Number(row.balance || 0)
      }))
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to load leaderboard", detail: err.message });
  }
});

app.post("/mining/claim", requireAuth, async (req, res) => {
  try {
    const user = await getUserFromJWT(req);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    const now = new Date();
    const lastClaim = new Date(user.last_claim);
    const elapsedMs = now - lastClaim;
    const elapsedHours = elapsedMs / (1000 * 60 * 60);
    const maxHours = Number(user.claim_period);
    const validHours = Math.min(elapsedHours, maxHours);

    if (validHours <= 0) {
      return res.status(400).json({ error: "Too early" });
    }

    const rate = calculateRate(user);
    const pointsEarned = Math.floor(validHours * rate);

    await pool.query(
      `UPDATE users
       SET mining_points = mining_points + $1,
           last_claim = NOW()
       WHERE id = $2`,
      [pointsEarned, user.id]
    );

    return res.json({
      success: true,
      pointsEarned,
      rate,
      validHours
    });
  } catch (err) {
    return res.status(500).json({ error: "Claim failed", detail: err.message });
  }
});

app.post("/mining/convert", requireAuth, async (req, res) => {
  try {
    const user = await getUserFromJWT(req);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    const points = Number(user.mining_points || 0);
    const tageEarned = Math.floor(points / 1000);

    if (tageEarned <= 0) {
      return res.status(400).json({ error: "Not enough mining points" });
    }

    await pool.query(
      `UPDATE users
       SET balance = balance + $1,
           mining_points = mining_points - ($1 * 1000)
       WHERE id = $2`,
      [tageEarned, user.id]
    );

    return res.json({ success: true, tageEarned });
  } catch (err) {
    return res.status(500).json({ error: "Convert failed", detail: err.message });
  }
});

app.post("/upgrade/claim-period", requireAuth, async (req, res) => {
  const requested = Number(req.body?.requested);
  if (![4, 8, 24].includes(requested)) {
    return res.status(400).json({ error: "requested must be 4, 8, or 24" });
  }

  try {
    const user = await getUserFromJWT(req);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (Number(user.claim_period) >= requested) {
      return res.status(400).json({ error: "Already at this claim period or higher" });
    }

    if (requested === 24) {
      if (!user.is_vip) {
        return res.status(402).json({
          error: "24h claim period requires premium payment"
        });
      }

      await pool.query("UPDATE users SET claim_period = 24 WHERE id = $1", [user.id]);
      return res.json({ success: true, claimPeriod: 24, cost: 0 });
    }

    const cost = CLAIM_PERIOD_COST[requested];
    if (Number(user.balance) < cost) {
      return res.status(400).json({ error: "Insufficient balance" });
    }

    await pool.query(
      `UPDATE users
       SET balance = balance - $1,
           claim_period = $2
       WHERE id = $3`,
      [cost, requested, user.id]
    );

    return res.json({ success: true, claimPeriod: requested, cost });
  } catch (err) {
    return res.status(500).json({ error: "Claim period upgrade failed", detail: err.message });
  }
});

app.post("/upgrade/multiplier", requireAuth, async (req, res) => {
  const requested = Number(req.body?.requestedMultiplier);
  if (!Number.isFinite(requested)) {
    return res.status(400).json({ error: "requestedMultiplier is required" });
  }

  if (requested > MAX_MULTIPLIER) {
    return res.status(400).json({ error: `Multiplier cannot exceed ${MAX_MULTIPLIER}x` });
  }

  const price = MULTIPLIER_UPGRADES[String(requested)];
  if (!price) {
    return res.status(400).json({ error: "Unsupported multiplier tier" });
  }

  try {
    const user = await getUserFromJWT(req);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (Number(user.mining_multiplier) >= requested) {
      return res.status(400).json({ error: "Already at this multiplier or higher" });
    }

    if (Number(user.balance) < price) {
      return res.status(400).json({ error: "Insufficient balance" });
    }

    await pool.query(
      `UPDATE users
       SET balance = balance - $1,
           mining_multiplier = $2
       WHERE id = $3`,
      [price, requested, user.id]
    );

    return res.json({
      success: true,
      multiplier: requested,
      cost: price
    });
  } catch (err) {
    return res.status(500).json({ error: "Multiplier upgrade failed", detail: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`API running on http://localhost:${PORT}`);
});

if (BOT_TOKEN && WEBAPP_URL) {
  const bot = new TelegramBot(BOT_TOKEN, { polling: BOT_POLLING });

  bot.onText(/\/start/, (msg) => {
    bot.sendMessage(msg.chat.id, "Open Mini App", {
      reply_markup: {
        keyboard: [[
          {
            text: "Open Mini App",
            web_app: {
              url: WEBAPP_URL
            }
          }
        ]],
        resize_keyboard: true
      }
    });
  });

  console.log("Telegram bot polling started");
} else {
  console.log("Telegram bot disabled (set BOT_TOKEN and WEBAPP_URL)");
}

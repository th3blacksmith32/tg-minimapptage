ALTER TABLE users
ADD COLUMN IF NOT EXISTS telegram_first_seen_at TIMESTAMP DEFAULT NOW(),
ADD COLUMN IF NOT EXISTS onboarding_claimed_at TIMESTAMP;

CREATE TABLE IF NOT EXISTS user_checkins (
  user_id TEXT NOT NULL,
  checkin_date DATE NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  PRIMARY KEY (user_id, checkin_date)
);

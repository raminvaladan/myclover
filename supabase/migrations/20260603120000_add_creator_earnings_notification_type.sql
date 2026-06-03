-- Add a notification type for when a creator receives their creator-fee payout
-- after a lottery is drawn. Previously the creator got the USDT + a transaction
-- row but no notification, so the earning was invisible in the bell feed.
ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'creator_earnings';

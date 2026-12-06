-- "Track expiry" now controls expiry warnings. Items whose active lots carry
-- an expiry date were getting warnings regardless of the flag; switch the flag
-- on for them so no existing warning disappears.
UPDATE `inventory_items` SET `is_tracked_by_expiry` = 1
WHERE `is_tracked_by_expiry` = 0
  AND `id` IN (
    SELECT DISTINCT `item_id` FROM `inventory_lots`
    WHERE `expires_at` IS NOT NULL AND `archived_at_UTC` IS NULL
  );
--> statement-breakpoint
-- New items track expiry unless told otherwise (the app's form already did).
ALTER TABLE `inventory_items` ALTER COLUMN `is_tracked_by_expiry` SET DEFAULT 1;

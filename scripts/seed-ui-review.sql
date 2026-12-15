-- Apply only to a disposable development database after pnpm db:seed.
PRAGMA foreign_keys = ON;
BEGIN;
INSERT OR IGNORE INTO Event (id, title, location, dateTime, ownerId, currentGameId, updatedAt)
VALUES ('review-invite-event', 'Friday football at Riverside', 'Riverside, Pitch 2',
  (unixepoch() + 86400) * 1000, 'demo-organizer-001', 'review-invite-game', unixepoch() * 1000);
INSERT OR IGNORE INTO Game (id, eventId, dateTime, updatedAt)
SELECT 'review-invite-game', id, dateTime, unixepoch() * 1000 FROM Event WHERE id = 'review-invite-event';
INSERT OR IGNORE INTO EventPlayer (id, eventId, name, updatedAt)
VALUES ('review-invite-player', 'review-invite-event', 'Guest Player', unixepoch() * 1000);
INSERT OR IGNORE INTO PlayerInvite (id, gameId, eventPlayerId, invitedByUserId, token, updatedAt)
VALUES ('review-invite', 'review-invite-game', 'review-invite-player', 'demo-organizer-001', 'review-synthetic-invite', unixepoch() * 1000);
INSERT OR IGNORE INTO InAppNotification (id, userId, eventId, type, title, body, url, createdAt)
VALUES ('review-notification', 'demo-organizer-001', 'review-invite-event', 'player_invited',
  'Game invitation', 'You have an invitation to Friday football at Riverside.', '/invite/review-synthetic-invite', unixepoch() * 1000);
COMMIT;

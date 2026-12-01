-- Anonymous device follows (#1637): a signed-out visitor follows an Event
-- with the random id carried by their signed device cookie.
CREATE TABLE "DeviceEventFollow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DeviceEventFollow_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "DeviceEventFollow_deviceId_idx" ON "DeviceEventFollow"("deviceId");

-- CreateIndex
CREATE INDEX "DeviceEventFollow_eventId_idx" ON "DeviceEventFollow"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceEventFollow_eventId_deviceId_key" ON "DeviceEventFollow"("eventId", "deviceId");

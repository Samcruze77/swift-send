-- Data backfill for databases created before Phase 2: every delivery that currently holds a rider gets the live
-- assignment record the dispatch engine now requires (and its two uniqueness guards).
-- Pre-pickup jobs become OFFERED with an already-expired deadline so the maintenance worker re-offers or releases
-- them cleanly; jobs the rider already accepted/started become ACCEPTED. Safe to run on an empty database.
INSERT INTO "DispatchAssignment" ("id", "deliveryId", "riderId", "attempt", "status", "strategy", "offeredAt", "expiresAt", "activeDeliveryKey", "activeRiderKey")
SELECT
  gen_random_uuid()::text,
  d."id",
  d."riderId",
  1,
  (CASE WHEN d."status" = 'RIDER_ASSIGNED' THEN 'OFFERED' ELSE 'ACCEPTED' END)::"AssignmentStatus",
  'backfill',
  COALESCE(d."assignedAt", d."createdAt"),
  CASE WHEN d."status" = 'RIDER_ASSIGNED' THEN now() - interval '1 minute' ELSE now() + interval '1 day' END,
  d."id",
  d."riderId"
FROM "Delivery" d
WHERE d."riderId" IS NOT NULL
  AND d."status" IN ('RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION')
ON CONFLICT DO NOTHING;

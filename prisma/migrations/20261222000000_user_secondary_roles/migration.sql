-- Add secondary (additional) roles to users: union-of-privileges multi-role.
ALTER TABLE "users" ADD COLUMN "secondaryRoles" "UserRole"[] NOT NULL DEFAULT '{}'::"UserRole"[];

-- The sample module's one table. Replace it with the plugin's own schema.
CREATE TABLE "note" (
    "id"         TEXT PRIMARY KEY NOT NULL,
    "text"       TEXT NOT NULL,
    "created_at" TEXT NOT NULL
);

CREATE INDEX "note_created_at" ON "note" ("created_at");

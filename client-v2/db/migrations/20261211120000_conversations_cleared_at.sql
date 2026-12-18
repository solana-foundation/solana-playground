-- When a conversation was last cleared (HOO-1742), null until it is.
--
-- A clear deletes the conversation's messages and keeps its row. Every device
-- keeps its own copy of a thread and pushes it again, and a push upserts by
-- id, so the cleared messages would come back on the next turn of any device
-- that still holds them. A push therefore names the clear it has seen, and
-- one that names another is refused (`ThreadCleared`). The value is the
-- server's own clock, compared for equality only: no device's `createdAt` is
-- ever compared with it.

-- migrate:up

alter table conversations add column cleared_at timestamp(3) with time zone;

-- migrate:down

alter table conversations drop column cleared_at;

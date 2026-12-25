-- One recipient per event. The notification itself is the durable inbox receipt.
CREATE TABLE notifications (
    event_id UUID PRIMARY KEY REFERENCES payment_outbox(event_id),
    user_id UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX notification_history ON notifications(user_id, created_at DESC, event_id DESC);

CREATE TABLE notification_dead_letters (
    topic TEXT NOT NULL,
    partition_id INT NOT NULL,
    record_offset BIGINT NOT NULL,
    event_id UUID,
    aggregate_id UUID,
    reason TEXT NOT NULL CHECK (reason IN ('invalid_event','unknown_completion','retries_exhausted')),
    value_sha256 CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (topic, partition_id, record_offset)
);

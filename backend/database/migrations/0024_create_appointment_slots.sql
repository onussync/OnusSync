CREATE TABLE appointment_resources (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    location_id uuid NULL,
    name text NOT NULL,
    service_type text NOT NULL,
    status text NOT NULL DEFAULT 'active',
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT appointment_resources_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT appointment_resources_business_location_fk
        FOREIGN KEY (business_id, location_id)
        REFERENCES business_locations (business_id, id)
        ON DELETE RESTRICT,
    CONSTRAINT appointment_resources_name_valid CHECK (
        name = btrim(name) AND char_length(name) BETWEEN 1 AND 120
    ),
    CONSTRAINT appointment_resources_service_type_valid CHECK (
        service_type = btrim(service_type) AND char_length(service_type) BETWEEN 1 AND 80
    ),
    CONSTRAINT appointment_resources_status_valid CHECK (
        status IN ('active', 'archived')
    )
);

CREATE UNIQUE INDEX appointment_resources_business_name_unique
    ON appointment_resources (business_id, lower(name))
    WHERE status = 'active';

CREATE TRIGGER appointment_resources_set_updated_at
    BEFORE UPDATE ON appointment_resources
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE appointment_slots (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
    location_id uuid NULL,
    resource_id uuid NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    capacity integer NOT NULL DEFAULT 1,
    status text NOT NULL DEFAULT 'available',
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT appointment_slots_business_id_unique UNIQUE (business_id, id),
    CONSTRAINT appointment_slots_business_location_fk
        FOREIGN KEY (business_id, location_id)
        REFERENCES business_locations (business_id, id)
        ON DELETE RESTRICT,
    CONSTRAINT appointment_slots_business_resource_fk
        FOREIGN KEY (business_id, resource_id)
        REFERENCES appointment_resources (business_id, id)
        ON DELETE RESTRICT,
    CONSTRAINT appointment_slots_window_valid CHECK (ends_at > starts_at),
    CONSTRAINT appointment_slots_capacity_valid CHECK (capacity BETWEEN 1 AND 100),
    CONSTRAINT appointment_slots_status_valid CHECK (
        status IN ('available', 'reserved', 'booked', 'cancelled')
    ),
    CONSTRAINT appointment_slots_resource_window_unique UNIQUE (
        business_id,
        resource_id,
        starts_at,
        ends_at
    )
);

CREATE INDEX appointment_slots_business_window_idx
    ON appointment_slots (business_id, status, starts_at ASC);

CREATE INDEX appointment_slots_resource_window_idx
    ON appointment_slots (business_id, resource_id, starts_at ASC);

CREATE TRIGGER appointment_slots_set_updated_at
    BEFORE UPDATE ON appointment_slots
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();


"""cameras.installed_on -- the install date the gap report measures age
from; and a statement-level trigger so audit_events cannot be emptied with
TRUNCATE, which the row-level trigger of 202608311800 never sees

Revision ID: 202610102000
Revises: 202610101900
Create Date: 2026-10-10

"""

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision = "202610102000"
down_revision = "202610101900"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("cameras", sa.Column("installed_on", sa.Date(), nullable=True))
    # Reuses the 202608311800 function: for TRUNCATE its one permitted case
    # (an UPDATE that only clears actor_user_id) cannot match, so it raises
    # 'audit_events are append-only'. Also fires for TRUNCATE ... CASCADE
    # reaching this table from users.
    op.execute(
        """
        CREATE TRIGGER trg_audit_events_no_truncate
        BEFORE TRUNCATE ON audit_events
        FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_event_mutation();
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER trg_audit_events_no_truncate ON audit_events")
    op.drop_column("cameras", "installed_on")

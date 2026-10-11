"""sightings.client_ref: an optional worker-chosen idempotency key, so a
sighting POST resent after a lost response is not stored twice

Revision ID: 202610111000
Revises: 202610102100
Create Date: 2026-10-11

"""

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision = "202610111000"
down_revision = "202610102100"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Nullable, and a unique index skips NULLs: every existing row keeps
    # NULL, so this cannot fail on, or need to touch, sightings already
    # stored (duplicates among them included).
    op.add_column("sightings", sa.Column("client_ref", sa.Text(), nullable=True))
    op.create_index("uq_sightings_client_ref", "sightings", ["client_ref"], unique=True)


def downgrade() -> None:
    op.drop_index("uq_sightings_client_ref", table_name="sightings")
    op.drop_column("sightings", "client_ref")

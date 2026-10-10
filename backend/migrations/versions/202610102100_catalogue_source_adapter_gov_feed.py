"""catalogue_sources.adapter may also be 'gov_feed' -- the id-and-name
catalogue format, registered as a second named-source adapter

Revision ID: 202610102100
Revises: 202610102000
Create Date: 2026-10-10

"""

from alembic import op

# revision identifiers, used by Alembic.
revision = "202610102100"
down_revision = "202610102000"
branch_labels = None
depends_on = None

_NAME = "ck_catalogue_sources_adapter"


def upgrade() -> None:
    op.drop_constraint(_NAME, "catalogue_sources", type_="check")
    op.create_check_constraint(_NAME, "catalogue_sources", "adapter IN ('sentinel_default', 'gov_feed')")


def downgrade() -> None:
    # Fails, on purpose, while a gov_feed source exists: its cameras point
    # at it, so it is not this migration's to delete. Remove or re-point the
    # source first.
    op.drop_constraint(_NAME, "catalogue_sources", type_="check")
    op.create_check_constraint(_NAME, "catalogue_sources", "adapter IN ('sentinel_default')")

"""cameras.properties_source -- where a camera's codec, resolution, frame
rate and bitrate came from: the catalogue entry or the stream probe

Revision ID: 202610101900
Revises: 202609141500
Create Date: 2026-10-10

"""

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision = "202610101900"
down_revision = "202609141500"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("cameras", sa.Column("properties_source", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_cameras_properties_source",
        "cameras",
        "properties_source IS NULL OR properties_source IN ('catalogue', 'probe')",
    )
    # Until this revision only the probe wrote these columns (the sync left
    # them alone), so any value already stored was measured.
    op.execute(
        "UPDATE cameras SET properties_source = 'probe' "
        "WHERE codec IS NOT NULL OR width IS NOT NULL OR height IS NOT NULL OR fps IS NOT NULL"
    )


def downgrade() -> None:
    op.drop_constraint("ck_cameras_properties_source", "cameras", type_="check")
    op.drop_column("cameras", "properties_source")

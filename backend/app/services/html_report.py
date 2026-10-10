"""Jinja HTML rendering and WeasyPrint PDF responses shared by the report exports."""

import os

from fastapi.responses import Response
from jinja2 import Environment, FileSystemLoader

TEMPLATE_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "templates")
_jinja_env = Environment(loader=FileSystemLoader(TEMPLATE_DIR), autoescape=True)


def render_template(name: str, **context) -> str:
    return _jinja_env.get_template(name).render(**context)


def pdf_response(html: str, filename: str) -> Response:
    from weasyprint import HTML

    pdf_bytes = HTML(string=html, base_url=TEMPLATE_DIR).write_pdf()
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )

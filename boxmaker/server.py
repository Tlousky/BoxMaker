from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
import uvicorn

from boxmaker.engine import (
    GeneratorNotFoundError,
    InvalidParameterError,
    RenderError,
    get_generator_schema,
    list_generators,
    render_svg,
)
from boxmaker.models import GeneratorCatalog, GeneratorSchema, RenderRequest, RenderResult

DEFAULT_WEB_DIR = Path(__file__).resolve().parent.parent / "web"


def create_app(web_dir: Path | None = None) -> FastAPI:
    api = FastAPI(title="BoxMaker API", version="0.1.0")

    @api.exception_handler(GeneratorNotFoundError)
    async def _handle_not_found(_request: Request, exc: GeneratorNotFoundError) -> JSONResponse:
        return JSONResponse(status_code=404, content={"detail": str(exc)})

    @api.exception_handler(InvalidParameterError)
    async def _handle_invalid_param(_request: Request, exc: InvalidParameterError) -> JSONResponse:
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    @api.exception_handler(RenderError)
    async def _handle_render_error(_request: Request, exc: RenderError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"detail": str(exc)})

    @api.get("/api/health")
    def health() -> dict[str, object]:
        return {
            "status": "ok",
            "generator_count": len(list_generators().generators),
        }

    @api.get("/api/generators", response_model=GeneratorCatalog)
    def get_generators() -> GeneratorCatalog:
        return list_generators()

    @api.get("/api/generators/{generator_id}", response_model=GeneratorSchema)
    def get_generator(generator_id: str) -> GeneratorSchema:
        return get_generator_schema(generator_id)

    @api.post("/api/generators/{generator_id}/render", response_model=RenderResult)
    def render_generator(generator_id: str, payload: RenderRequest) -> RenderResult:
        return render_svg(generator_id, payload.params)

    @api.post("/api/generators/{generator_id}/svg")
    def download_generator_svg(generator_id: str, payload: RenderRequest) -> Response:
        result = render_svg(generator_id, payload.params)
        return Response(
            content=result.svg,
            media_type="image/svg+xml",
            headers={
                "Content-Disposition": f'attachment; filename="{result.suggested_filename}"'
            },
        )

    static_dir = DEFAULT_WEB_DIR if web_dir is None else web_dir
    if static_dir.is_dir():
        api.mount("/", StaticFiles(directory=static_dir, html=True), name="web")

    return api


app = create_app()


def main() -> None:
    uvicorn.run("boxmaker.server:app", host="127.0.0.1", port=8000)


if __name__ == "__main__":
    main()

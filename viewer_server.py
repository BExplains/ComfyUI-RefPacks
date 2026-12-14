"""Inspection routes served only by the user's ComfyUI server."""
import asyncio
from pathlib import Path

from aiohttp import web
from server import PromptServer

from .nodes import _path, _references_path
from .viewer import MAX_READ, get_snapshot, remember
from .viewer_chain import chain_reference, maximum_megapixels
from .viewer_video import encode_video
from .defaults import defaults


def file_path(kind, filename):
    if kind not in ("asset", "bundle") or not isinstance(filename, str) or not filename.endswith(".safetensors"):
        raise ValueError("Choose a RefPack .safetensors asset or bundle.")
    return (_path if kind == "asset" else _references_path)(filename)


def source(request):
    if request.query.get("token"):
        return get_snapshot(request.query["token"])
    return file_path(request.query.get("kind"), request.query.get("filename", ""))


async def chain(request):
    try:
        recipe = await request.json()
        references = await asyncio.to_thread(chain_reference, recipe, file_path)
        if not references or not references.get("groups"):
            raise ValueError("This chain contains no enabled RefPacks.")
        token = remember(references, "Reference chain")
        return web.json_response({"token": token, "groups": len(references["groups"])}, headers={"Cache-Control": "no-store"})
    except (ValueError, TypeError, KeyError, OSError, LookupError) as error:
        raise web.HTTPBadRequest(text=str(error))


async def asset_defaults(request):
    try:
        path = file_path("asset", request.query["filename"])
        change = None
        if request.method == "POST":
            if request.content_type != "application/json":
                raise web.HTTPUnsupportedMediaType()
            change = await request.json()
            if not isinstance(change, dict):
                raise ValueError("Expected a default edit.")
        result = await asyncio.to_thread(defaults, path, change)
        return web.json_response(result, headers={"Cache-Control": "no-store"})
    except (ValueError, OSError, LookupError, TypeError) as error:
        raise web.HTTPBadRequest(text=str(error))


async def megapixels(request):
    try:
        path = file_path("asset", request.query.get("filename", ""))
        limit = await asyncio.to_thread(maximum_megapixels, path)
        return web.json_response({"megapixels": limit}, headers={"Cache-Control": "no-store"})
    except (ValueError, OSError, LookupError, TypeError, KeyError) as error:
        raise web.HTTPBadRequest(text=str(error))


async def info(request):
    try:
        item = source(request)
        size = item.stat().st_size if isinstance(item, Path) else item.size
        videos = {} if isinstance(item, Path) else item.video_info()
        return web.json_response({"name": item.name, "size": size, "videos": videos}, headers={"Cache-Control": "no-store"})
    except (ValueError, OSError, LookupError) as error:
        raise web.HTTPBadRequest(text=str(error))


def read_source(item, start, end):
    if isinstance(item, Path):
        size = item.stat().st_size
        if not 0 <= start <= end <= size or end - start > MAX_READ:
            raise ValueError("Invalid inspection byte range.")
        with item.open("rb") as handle:
            handle.seek(start)
            return handle.read(end - start)
    return item.read(start, end)


async def read(request):
    try:
        item = source(request)
        start, end = int(request.query["start"]), int(request.query["end"])
        data = await asyncio.to_thread(read_source, item, start, end)
        return web.Response(body=data, content_type="application/octet-stream", headers={"Cache-Control": "no-store"})
    except (ValueError, KeyError, OSError, LookupError) as error:
        raise web.HTTPBadRequest(text=str(error))


async def asset(request):
    filename = request.match_info["filename"]
    if filename not in {"index.html", "styles.css", "app.mjs", "refpack.mjs", "example.mjs", "bridge.mjs", "playback.mjs"}:
        raise web.HTTPNotFound()
    return web.FileResponse(Path(__file__).parent / "web" / "viewer" / filename)


async def video(request):
    try:
        snapshot = get_snapshot(request.query["token"])
        pixels, fps = snapshot.video_frames(int(request.query["entry"]))
        data = await asyncio.to_thread(encode_video, pixels, fps)
        return web.Response(body=data, content_type="video/mp4", headers={"Cache-Control": "no-store"})
    except (ValueError, KeyError, LookupError, ImportError, RuntimeError) as error:
        raise web.HTTPBadRequest(text=str(error))


async def brand_asset(request):
    filename = request.match_info["filename"]
    if filename not in {f"refpacks-{kind}-{color}.svg" for kind in ("icon", "logo") for color in ("color", "black", "white")}:
        raise web.HTTPNotFound()
    return web.FileResponse(Path(__file__).parent / "web" / "brand" / filename)


def register_routes():
    routes = PromptServer.instance.routes
    routes.get("/refpacks/inspect/defaults")(asset_defaults)
    routes.post("/refpacks/inspect/defaults")(asset_defaults)
    routes.get("/refpacks/inspect/megapixels")(megapixels)
    routes.get("/refpacks/inspect/info")(info)
    routes.get("/refpacks/inspect/read")(read)
    routes.post("/refpacks/inspect/chain")(chain)
    routes.get("/refpacks/inspect/video")(video)
    # ComfyUI adds /api aliases for RouteDefs, but not static mounts.
    routes.get("/refpacks/viewer/{filename}")(asset)
    routes.get("/refpacks/brand/{filename}")(brand_asset)

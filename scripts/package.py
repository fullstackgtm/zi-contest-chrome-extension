"""Build a reproducible, root-installable MV3 zip from an explicit file list."""
from hashlib import sha256
from pathlib import Path
import json
import re
import zipfile

root = Path(__file__).resolve().parent.parent
manifest = json.loads((root / "manifest.json").read_text())
version = manifest["version"]
if json.loads((root / "package.json").read_text())["version"] != version:
    raise ValueError("package.json and manifest.json disagree")

include = {
    "manifest.json", "data/sample.js", "icons/icon128.png", "offscreen/ai.html", "offscreen/ai.js",
    "sidepanel/panel.html", "sidepanel/panel.css", "sidepanel/panel.js",
    "src/background.js", "src/cache.js", "src/classify.js", "src/content.js", "src/content.css",
    "src/drawer.js", "src/drawer.css", "src/icp.js", "src/llm.js", "src/model.js", "src/oauth.js",
    "src/page-hook.js", "src/people.js", "src/research.js", "src/resolve.js", "src/sample.js",
    "src/settings.js", "src/skin.js", "src/skin.css", "src/ui.js", "src/views.js",
    "src/x-profile.js", "src/zoominfo.js",
}

required = {manifest["background"]["service_worker"], manifest["side_panel"]["default_path"]}
for icons in (manifest["icons"], manifest["action"]["default_icon"]):
    required.update(icons.values())
for block in manifest["content_scripts"]:
    required.update(block.get("js", []))
    required.update(block.get("css", []))

for name in include:
    path = root / name
    if not path.is_file() or path.resolve() != path:
        raise ValueError("Missing or linked file " + name)
    if path.suffix == ".js":
        refs = re.findall(r"""^(?:import|export)\s+(?:[^'"\n]+?\sfrom\s+)?["'](\.[^'"]+)["']""",
                          path.read_text(), re.MULTILINE)
    elif path.suffix == ".html":
        refs = re.findall(r"""(?:src|href)=["']([^'"]+)["']""", path.read_text())
    else:
        refs = []
    for ref in refs:
        required.add(str((path.parent / ref).resolve().relative_to(root)))

if not required.issubset(include):
    raise ValueError("Missing runtime assets " + str(required - include))

destination = root / "dist" / ("LinkedX-" + version + ".zip")
destination.parent.mkdir(exist_ok=True)
temp = destination.with_suffix(".zip.tmp")
try:
    with zipfile.ZipFile(temp, "w") as package:
        for name in sorted(include):
            entry = zipfile.ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            package.writestr(entry, (root / name).read_bytes(), zipfile.ZIP_DEFLATED, compresslevel=9)
    with zipfile.ZipFile(temp, "r") as package:
        if package.testzip() or set(package.namelist()) != include:
            raise ValueError("Archive verification failed")
        if json.loads(package.read("manifest.json")) != manifest:
            raise ValueError("Manifest changed during packaging")
    temp.replace(destination)
finally:
    temp.unlink(missing_ok=True)

print(f"Wrote {destination.relative_to(root)} · {len(include)} files · SHA256 {sha256(destination.read_bytes()).hexdigest()}")

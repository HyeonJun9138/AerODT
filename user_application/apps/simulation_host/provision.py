"""Configure a standalone AeroDT Compose bundle. Python standard library only."""

import argparse
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sys
import tempfile
import unicodedata
from urllib.parse import urlsplit

IMAGE = "aerodt/dashboard:20261216"
SOCKET = "/run/aerodt"
APP = "/opt/aerodt"
HERE = Path(__file__).resolve().parent
PROFILE_FILE = HERE / "profiles.json"
if not PROFILE_FILE.exists():
    PROFILE_FILE = HERE.parents[1] / "configs/simulation_host/profiles.json"
PROFILES = json.loads(PROFILE_FILE.read_text(encoding="utf-8"))
PROVIDERS = ("vworld", "cesium", "datago", "opensky")
DATA = (
    "terrain/conditioned_urban_riverside_20260921/package",
    "terrain/fabdem_v1_2/package",
    "imagery/ngii_ortho/package/ngii_ortho.mbtiles",
    "space_assets/web",
    "aam_watch",
    "models/landing_assist",
    "models/drone_urban/pretrained",
)


def valid_origin(value):
    """One canonical browser origin. Plain HTTP is limited to loopback."""
    origin = urlsplit(value)
    if (origin.scheme not in ("https", "http") or not origin.hostname or origin.username is not None
            or origin.query or origin.fragment or origin.path not in ("", "/")
            or not re.fullmatch(r"[a-zA-Z0-9.-]+(?::[0-9]+)?", origin.netloc)):
        raise ValueError("Use a DNS name or IPv4 address, with no URL path.")
    if origin.scheme == "http" and origin.hostname not in ("localhost", "127.0.0.1"):
        raise ValueError("An external address requires an HTTPS origin.")
    default = 443 if origin.scheme == "https" else 80
    port = origin.port
    if port == 0:
        raise ValueError("Invalid port")
    return f"{origin.scheme}://{origin.hostname}" + (f":{port}" if port and port != default else "")


def password_digest(password, salt):
    return hashlib.scrypt(password.encode("utf-8"), salt=bytes.fromhex(salt), n=2**17, r=8, p=1,
                          maxmem=192 * 1024 * 1024, dklen=32).hex()


def valid_new_password(password):
    return (len(password) <= 256 and len(password.strip()) >= 10
            and re.search(r"[a-zA-Z]", password) is not None
            and re.search(r"[0-9]", password) is not None
            and any(unicodedata.category(c)[0] in ("P", "S") for c in password))


def new_credentials(password):
    if not valid_new_password(password):
        raise ValueError("Use 10 to 256 characters including an English letter, a digit and a symbol.")
    salt = secrets.token_hex(16)
    return {"salt": salt, "scrypt": password_digest(password, salt)}


def check_accounts(accounts):
    seen = set()
    if not isinstance(accounts, dict) or not accounts:
        raise ValueError("At least one account is required.")
    for username, user in accounts.items():
        if not re.fullmatch("[a-z0-9][a-z0-9_-]{0,31}", username):
            raise ValueError("Use a lower-case account name (a-z, 0-9, _, -), up to 32 characters.")
        if (not re.fullmatch(r"w[0-9a-f]{16}", user["id"]) or user["id"] in seen
                or not re.fullmatch("[0-9a-f]{32}", user["salt"])
                or not re.fullmatch("[0-9a-f]{64}", user["scrypt"])
                or user["profile"] not in PROFILES or user.get("role", "operator") not in
                ("operator", "signup", "developer")):
            raise ValueError("Invalid account registry.")
        seen.add(user["id"])
    return accounts


def _service(role, cpus, memory):
    return {
        "image": IMAGE, "command": [role], "init": True, "read_only": True,
        "cpus": cpus, "mem_limit": f"{memory}m", "pids_limit": 256,
        "tmpfs": ["/tmp:rw,nosuid,nodev,size=256m,mode=1777"],
        "cap_drop": ["ALL"], "security_opt": ["no-new-privileges:true"],
        "stop_grace_period": "45s",
        "logging": {"options": {"max-size": "10m", "max-file": "3"}},
        "healthcheck": {
            "test": ["CMD", "python", "-m", "user_application.apps.simulation_host", "check", role],
            "interval": "20s", "timeout": "6s", "start_period": "45s", "retries": 3,
        },
    }


def compose(directory, settings, accounts):
    """One cgroup and private persistent disk per operator, with only one published port."""
    origin = valid_origin(settings["origin"])
    port = settings["port"]
    if (type(port) is not int or not 1024 <= port <= 65535
            or not re.fullmatch("aerodt_[0-9a-f]{12}", settings["project"])):
        raise ValueError("Invalid local port or project name.")
    if type(settings["idle_seconds"]) is not int or not 60 <= settings["idle_seconds"] <= 86400:
        raise ValueError("idle_seconds must be 60..86400.")
    if type(settings["login_hours"]) is not int or not 1 <= settings["login_hours"] <= 24:
        raise ValueError("login_hours must be 1..24.")
    portal = _service("portal", 1, 768)
    development = settings.get("development", False)
    graphics = settings.get("graphics", "cpu")
    if type(development) is not bool or graphics not in ("cpu", "gpu", "wsl"):
        raise ValueError("development must be a boolean and graphics must be cpu, gpu or wsl.")
    if development and origin != f"http://127.0.0.1:{port}":
        raise ValueError("The development login is only available at the local loopback origin.")
    portal.update(ports=[f"127.0.0.1:{port}:8080"], secrets=["accounts"], volumes=["members:/var/lib/aerodt"],
                  environment={"AERODT_ORIGIN": origin, "AERODT_LOGIN_HOURS": str(settings["login_hours"]),
                               "AERODT_DEVELOPMENT": "1" if development else "0"})
    result = {"name": settings["project"], "services": {}, "volumes": {"members": {}},
              "secrets": {"accounts": {"file": "./secrets/accounts.json"}}}
    if not development and (directory / "secrets/mail.json").is_file():
        result["secrets"]["mail"] = {"file": "./secrets/mail.json"}
        portal["secrets"].append("mail")
    providers = [name for name in (*PROVIDERS, "research_pin") if (directory / f"secrets/{name}.json").is_file()]
    for name in providers:
        result["secrets"][name] = {"file": f"./secrets/{name}.json"}
    for user in check_accounts(accounts).values():
        if user.get("role") == "developer" and not development:
            continue
        name = user["id"]
        profile = PROFILES[user["profile"]]
        service = _service("worker", profile["cpus"], profile["memory_mib"])
        result["services"][name] = service
        result["volumes"][name + "_data"] = {}
        result["volumes"][name + "_run"] = {}
        service.update(shm_size="512m", environment={"AERODT_PROFILE": user["profile"], "AERODT_ORIGIN": origin,
                                    "AERODT_IDLE_SECONDS": str(settings["idle_seconds"]), "AERODT_GRAPHICS": graphics},
                       volumes=[f"{name}_data:{APP}/data/workspace", f"{name}_run:{SOCKET}"])
        if graphics == "gpu":
            # GPU sharing is opt-in. The orchestrator, not this application, chooses hardware partitions.
            service["gpus"] = "all"
            service["environment"]["NVIDIA_DRIVER_CAPABILITIES"] = "graphics,utility,compute"
        elif graphics == "wsl":
            # Use the WSL GPU bridge with surfaceless EGL. Do not share the desktop X server.
            service["devices"] = ["/dev/dxg:/dev/dxg"]
            service["volumes"].append("/usr/lib/wsl:/usr/lib/wsl:ro")
            service["environment"].update(LD_LIBRARY_PATH="/usr/lib/wsl/lib", EGL_PLATFORM="surfaceless",
                                          MESA_D3D12_DEFAULT_ADAPTER_NAME="NVIDIA")
        if providers:
            service["secrets"] = providers
        network = directory / "assets/simulation"
        if network.is_dir():
            for source in ("vertiports.json", "routes.json", "examples/fpl_all.csv"):
                file = network / source
                if not file.is_file() or file.resolve() != file.absolute():
                    raise ValueError(f"Missing or indirect network file: {source}")
                service["volumes"].append(f"./assets/simulation/{source}:/opt/network/{source}:ro")
        for relative in DATA:
            path = directory / "assets" / relative
            if path.exists():
                if path.resolve() != path.absolute():
                    raise ValueError(f"Use a copied asset package: {relative}")
                service["volumes"].append(f"./assets/{relative}:{APP}/data/workspace/{relative}:ro")
        portal["volumes"].append(f"{name}_run:{SOCKET}/workers/{name}:ro")
    # A failed engine must not prevent other operators from signing in.
    result["services"]["portal"] = portal
    return result


def _save(path, contents, mode=0o644):
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as tmp:
        json.dump(contents, tmp, ensure_ascii=False, indent=2)
        tmp.write("\n")
    staged = Path(tmp.name)
    try:
        if os.name == "posix":
            staged.chmod(mode)
        staged.replace(path)
    finally:
        staged.unlink(missing_ok=True)


def verify(directory):
    """Check the transfer without loading the image, importing any models, or opening a database."""
    base = Path(directory).resolve()
    count = 0
    for folder, name in ((base, "bundle_sha256.json"), (base / "assets", "sha256.json")):
        index = folder / name
        if index.resolve() != index:
            raise ValueError("Do not follow links in a bundle.")
        files = json.loads(index.read_text(encoding="utf-8"))
        if not isinstance(files, dict) or not files:
            raise ValueError("Expected a non-empty checksum list.")
        if folder == base and files.keys() != {"configure.py", "profiles.json", "README.md",
                                               "assets/sha256.json", "aerodt-dashboard.tar.gz"}:
            raise ValueError("Incomplete operator bundle.")
        for relative, digest in files.items():
            path = folder / relative
            if (path.resolve() != path or not path.resolve().is_relative_to(folder) or not path.is_file()
                    or not re.fullmatch("[0-9a-f]{64}", digest)):
                raise ValueError(f"Missing or invalid file: {relative}")
            with path.open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                    raise ValueError(f"SHA-256 mismatch: {relative}")
            count += 1
    return count


def configure(directory, command, *, username=None, password=None, profile=None, port=8767, origin=None,
              development=False, seats=1, graphics="cpu"):
    directory = Path(directory).resolve()
    config = directory / "deployment.json"
    credentials = directory / "secrets/accounts.json"
    if command == "init":
        if any(p.exists() for p in (config, credentials, directory / "compose.yaml")):
            raise ValueError("Deployment already exists. Use add, password, profile or render.")
        settings = dict(project="aerodt_" + secrets.token_hex(6), port=port, idle_seconds=1800,
                        development=development, graphics=graphics,
                        login_hours=8, origin=origin or f"http://127.0.0.1:{port}")
        accounts = {}
    else:
        settings = json.loads(config.read_text(encoding="utf-8"))
        accounts = check_accounts(json.loads(credentials.read_text(encoding="utf-8")))
    if command in ("seats", "init"):
        if not 0 <= seats <= 64:
            raise ValueError("Use 0..64 signup seats.")
        roles = ["signup"] * seats + (["developer"] if command == "init" and development else [])
        for role in roles:
            identifier = "w" + secrets.token_hex(8)
            accounts[identifier] = dict(id=identifier, role=role, profile=profile or "integrated",
                                        salt=secrets.token_hex(16), scrypt=secrets.token_hex(32))
    if command in ("add", "init"):
        if username in accounts:
            raise ValueError("Account already exists.")
        accounts[username] = dict(id="w" + secrets.token_hex(8), profile=profile or "integrated",
                                  **new_credentials(password))
    elif command not in ("render", "seats"):
        if username not in accounts or accounts[username].get("role"):
            raise ValueError("Unknown account.")
        if command == "password":
            accounts[username].update(new_credentials(password))
        elif command == "profile":
            accounts[username]["profile"] = profile
        elif command == "remove":
            del accounts[username]
        else:
            raise ValueError("Unknown command.")
    plan = compose(directory, settings, accounts)
    directory.mkdir(parents=True, exist_ok=True)
    credentials.parent.mkdir(mode=0o700, exist_ok=True)
    if command == "init":
        _save(config, settings)
    if command != "render":
        # Only the portal sees this file. Its parent is private on the host.
        _save(credentials, accounts, 0o444)
    _save(directory / "compose.yaml", plan)
    return settings["origin"], len(plan["services"]) - 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("verify").add_argument("--directory", type=Path, required=True)
    for cmd in ("init", "add", "password", "profile", "remove", "render", "seats"):
        sub = commands.add_parser(cmd)
        sub.add_argument("--directory", type=Path, required=True)
        if cmd not in ("render", "seats"):
            sub.add_argument("username")
        if cmd in ("init", "add", "profile", "seats"):
            sub.add_argument("--profile", choices=PROFILES, required=cmd == "profile")
        if cmd in ("init", "seats"):
            sub.add_argument("--seats", type=int, default=1, help="New isolated containers reserved for signups")
        if cmd == "init":
            sub.add_argument("--development", action="store_true", help="Loopback-only preview and developer button")
            sub.add_argument("--graphics", choices=("cpu", "gpu", "wsl"), default="cpu")
            sub.add_argument("--origin")
            sub.add_argument("--port", type=int, default=8767)
        if cmd in ("init", "add", "password"):
            sub.add_argument("--password-stdin", action="store_true")
    options = vars(parser.parse_args())
    if options["command"] in ("init", "add", "password"):
        if options.pop("password_stdin"):
            password = sys.stdin.readline().rstrip("\r\n")
        else:
            password = getpass.getpass("Password: ")
            if getpass.getpass("Confirm: ") != password:
                parser.error("Passwords differ.")
        options["password"] = password
    try:
        if options["command"] == "verify":
            print(f"Verified {verify(options['directory'])} files (SHA-256).")
            return
        origin, users = configure(**options)
    except (OSError, KeyError, TypeError, ValueError) as error:
        parser.error(str(error))
    print(f"{users} worker(s) | {origin}")
    print("Apply with docker compose up -d --force-recreate portal in the deployment directory.")
    print("For new or changed workers, run docker compose up -d --remove-orphans first.")


if __name__ == "__main__":
    main()

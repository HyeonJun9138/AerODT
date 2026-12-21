"""Explicit launch-time credential loading; never part of config or wire state.

Credentials are read from the local deployment first, then the operator profile. The launch
environment is not trusted to describe that profile: %LOCALAPPDATA% can be
missing or stale in a shell, so every profile-shaped location is tried in turn
and the failure names what was tried.
"""
import json
import os
from pathlib import Path
from urllib.parse import unquote

from user_application.apps.web_dashboard.protected_file import read_protected, save_protected

CREDENTIAL_DIRECTORY = 'AeroDT/credentials'


def provider_directory(root):
    from data.simulation.storage_layout import active_storage
    site = active_storage(root)
    return (site.workspace / "settings/providers" if site else
            Path(root) / "configs/web_dashboard/credentials")


LOCAL_CREDENTIAL_DIRECTORY = provider_directory(Path(__file__).resolve().parents[3])
PROVIDERS = {
    'cesium': {'accessToken': 'AERODT_CESIUM_ION_TOKEN'},
    'vworld': {'apiKey': 'AERODT_VWORLD_API_KEY'},
    'opensky': {'clientId': 'AERODT_OPENSKY_CLIENT_ID', 'clientSecret': 'AERODT_OPENSKY_CLIENT_SECRET'},
    'datago': {'serviceKey': 'AERODT_DATAGO_SERVICE_KEY'},
}
_loaded_from_store = set()


def _managed_path(provider):
    if provider not in PROVIDERS:
        raise ValueError('Unknown provider')
    return LOCAL_CREDENTIAL_DIRECTORY / (provider + ('.dpapi' if os.name == 'nt' else '.managed.json'))


def credential_paths(name, env, home=None):
    """Every place `name` may live, most specific first, without duplicates."""
    home = Path(home) if home else Path.home()
    roots = []
    local = env.get('LOCALAPPDATA')
    if local:
        roots.append(Path(local))
    profile = env.get('USERPROFILE')
    if profile:
        roots.append(Path(profile) / 'AppData/Local')
    roots.append(home / 'AppData/Local')
    roots.append(home / '.aerodt')
    paths = [LOCAL_CREDENTIAL_DIRECTORY / name]
    seen = {str(paths[0]).lower()}
    for root in roots:
        path = root / CREDENTIAL_DIRECTORY / name
        key = str(path).lower()
        if key not in seen:
            seen.add(key)
            paths.append(path)
    return paths


def _read(name, env, path, home, override):
    """Parsed JSON from `path`, or from the first location that has the file."""
    if path is None:
        try:
            return json.loads(read_protected(_managed_path(name.removesuffix('.json'))))
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            # Never silently fall back to a retired credential after a failed decrypt.
            raise ValueError(f'Cannot read managed {name} credential') from None
    candidates = [Path(path)] if path else credential_paths(name, env, home)
    tried = []
    failures = []
    for candidate in candidates:
        try:
            return json.loads(candidate.read_text(encoding='utf-8-sig'))
        except OSError as error:
            tried.append(str(candidate))
            # Do not include exception text: only paths and numeric OS codes.
            # Permission errors must not masquerade as missing credentials.
            failures.append((isinstance(error, FileNotFoundError),
                             f'{candidate}: {type(error).__name__} '
                             f'(errno={error.errno}, winerror={getattr(error, "winerror", None)})'))
        except ValueError:
            raise ValueError(f'{name} is not valid JSON ({candidate})') from None
    locations = ' | '.join(tried)
    if any(not missing for missing, _ in failures):
        details = ' | '.join(detail for _, detail in failures)
        raise ValueError(f'{name} could not be read. OS errors: {details}. '
                         f'Set {override} to override.') from None
    raise ValueError(f'{name} not found. Looked in: {locations}. '
                     f'Set {override} to override.') from None


def _values(provider, content):
    fields = PROVIDERS[provider]
    values = {}
    for field, variable in fields.items():
        raw = content.get(field) if isinstance(content, dict) else None
        if not isinstance(raw, str) or not raw.strip():
            raise ValueError(f'{provider}.json needs a string "{field}" field')
        value = raw.strip()
        if provider == 'datago':
            value = unquote(value)
        if not value or not value.isascii() or not value.isprintable() or any(c.isspace() for c in value):
            raise ValueError(f'Invalid {provider} credential')
        values[variable] = value
    return values


def _configure(provider, path, environ, home):
    env = os.environ if environ is None else environ
    variables = PROVIDERS[provider].values()
    if all(env.get(key) for key in variables):
        return
    content = _read(provider + '.json', env, path, home, ' and '.join(variables))
    env.update(_values(provider, content))
    if env is os.environ and path is None:
        _loaded_from_store.add(provider)


def configure_opensky(path=None, environ=None, home=None):
    _configure('opensky', path, environ, home)


def configure_cesium(path=None, environ=None, home=None):
    _configure('cesium', path, environ, home)


def configure_vworld(path=None, environ=None, home=None):
    _configure('vworld', path, environ, home)


def configure_datago(path=None, environ=None, home=None):
    """Accept both encoded and decoded data.go.kr portal keys."""
    _configure('datago', path, environ, home)


def provider_state(provider):
    """Report setup, not connectivity. Never return the values or file paths."""
    variables = PROVIDERS[provider].values()
    if provider not in _loaded_from_store and all(os.environ.get(key) for key in variables):
        return dict(state='external', pending=False)
    managed = _managed_path(provider)
    paths = [managed, *credential_paths(provider + '.json', os.environ)]
    try:
        if not any(path.is_file() for path in paths):
            return dict(state='missing', pending=False)
        saved = _read(provider + '.json', os.environ, None, None, ' and '.join(variables))
        values = _values(provider, saved)
    except (OSError, ValueError):
        return dict(state='invalid', pending=False)
    return dict(state='saved', pending=any(os.environ.get(k) != v for k, v in values.items()))


def save_provider(provider, fields):
    """Save one full replacement. Only the next server launch changes active clients."""
    path = _managed_path(provider)
    names = list(PROVIDERS[provider])
    if set(fields) != {'current', 'provider', 'value'} | ({'clientId'} if provider == 'opensky' else set()):
        raise ValueError('Unexpected credential fields')
    content = {name: fields['clientId' if name == 'clientId' else 'value'] for name in names}
    if any(len(value) > (256 if field == 'clientId' else 2048) for field, value in content.items()):
        raise ValueError('Invalid credential length')
    _values(provider, content)
    save_protected(path, json.dumps(content).encode('utf-8'))


def configure_airspace(environ=None, home=None):
    """Whichever airspace credential exists: the portal key, or a V-World key.
    Raises with both reasons when neither does."""
    env = os.environ if environ is None else environ
    reasons = []
    for configure in (configure_datago, configure_vworld):   # configure_vworld: the V-World loader above
        try:
            configure(environ=env, home=home)
            return
        except ValueError as error:
            reasons.append(str(error))
    raise ValueError(' / '.join(reasons))

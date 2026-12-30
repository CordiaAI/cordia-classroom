"""
Shared auth utility for CordiaClassroom.
Verifies Supabase access tokens locally against the project's published signing
keys, and falls back to supabase.auth.get_user() when local verification can't run.
"""

import os
import logging
import jwt
from fastapi import HTTPException
from supabase_auth.errors import AuthApiError, AuthInvalidJwtError
from database import get_auth_supabase
from services.models import current_user_id

logger = logging.getLogger(__name__)

_ASYMMETRIC_ALGORITHMS = ["ES256", "RS256"]
_jwks_client = None

# Tokens Supabase's OAuth server issues to connected apps (Claude and other MCP clients) carry a
# client_id, and the access-token hook gives them the mcp_client role and their own audience
# (supabase/migrations/*_oauth_lockdown.sql). The app's routes never accept them; only the
# dedicated /mcp/* routes will, and they verify those tokens on their own.
OAUTH_CLIENT_ROLE = "mcp_client"


def is_oauth_client_token(token: str) -> bool:
    """True for a token issued to a connected app. Read without verifying: it only ever rejects."""
    try:
        claims = jwt.decode(token, options={"verify_signature": False})
    except jwt.InvalidTokenError:
        return False
    return bool(claims.get("client_id")) or claims.get("role") == OAUTH_CLIENT_ROLE


def reject_oauth_client_token(token: str) -> None:
    if is_oauth_client_token(token):
        raise HTTPException(status_code=401, detail="Connected-app tokens can't be used here")


# The audience the access-token hook writes into connected-app tokens
# (supabase/migrations/*_oauth_lockdown.sql; web/lib/mcp/config.mjs has the same value).
MCP_TOKEN_AUDIENCE = os.getenv("MCP_TOKEN_AUDIENCE", "https://classroom.cordiacode.com/mcp")


def verify_mcp_token(authorization: str) -> tuple:
    """(user_id, token) for a connected app's valid token, for the /mcp/* routes only.

    Checks the signature against Supabase's published keys, the issuer, expiry, the MCP audience,
    the mcp_client role and the client_id. App sign-in tokens are refused (wrong audience). Whether
    the student still has the app connected is checked by the route (mcp_session_check)."""
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing connected-app token")
    token = authorization[7:].strip()
    client = _get_jwks_client()
    if client is None:
        raise HTTPException(status_code=503, detail="Sign-in keys unavailable")
    try:
        if jwt.get_unverified_header(token).get("alg") not in _ASYMMETRIC_ALGORITHMS:
            raise jwt.InvalidTokenError("unsupported algorithm")
        signing_key = client.get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=_key_algorithm(signing_key),
            audience=MCP_TOKEN_AUDIENCE,
            issuer=f"{os.getenv('SUPABASE_URL', '').rstrip('/')}/auth/v1",
            options={"require": ["exp", "sub"]},
        )
    except (jwt.InvalidTokenError, jwt.PyJWKClientError):
        raise HTTPException(status_code=401, detail="Invalid or expired connected-app token")
    if claims.get("role") != OAUTH_CLIENT_ROLE or not claims.get("client_id"):
        raise HTTPException(status_code=401, detail="Not a connected-app token")
    return claims["sub"], token


def _key_algorithm(signing_key) -> list:
    """Only the algorithm of the key the token names. A header claiming another algorithm (RS256 with an
    EC key) made PyJWT raise TypeError, a 500, instead of a refusal (SEC1 review)."""
    if signing_key.algorithm_name not in _ASYMMETRIC_ALGORITHMS:
        raise jwt.InvalidTokenError("unsupported key algorithm")
    return [signing_key.algorithm_name]


def _get_jwks_client():
    """One cached client per process; signing keys are refetched at most hourly."""
    global _jwks_client
    if _jwks_client is None:
        url = os.getenv("SUPABASE_URL", "").rstrip("/")
        if not url:
            return None
        _jwks_client = jwt.PyJWKClient(f"{url}/auth/v1/.well-known/jwks.json", cache_keys=True, lifespan=3600)
    return _jwks_client


def _verify_locally(token: str):
    """Return the user ID from a validly signed token, None if local checking isn't possible.

    Raises jwt.InvalidTokenError for a token that is expired, forged, or for another project.
    """
    if jwt.get_unverified_header(token).get("alg") not in _ASYMMETRIC_ALGORITHMS:
        return None
    client = _get_jwks_client()
    if client is None:
        return None
    try:
        signing_key = client.get_signing_key_from_jwt(token)
    except jwt.PyJWKClientError as e:
        logger.warning("Signing keys unavailable, verifying with Supabase: %s", e)
        return None
    claims = jwt.decode(
        token,
        signing_key.key,
        algorithms=_key_algorithm(signing_key),
        audience="authenticated",
        issuer=f"{os.getenv('SUPABASE_URL', '').rstrip('/')}/auth/v1",
        options={"require": ["exp", "sub"]},
    )
    return claims["sub"]


class TokenExpired(HTTPException):
    """A 401 for a token whose signature checked out locally but whose time is up: a real student whose session needs a
    refresh. rate_limit.failed_sign_in leaves these uncounted; every other failed sign-in counts against its address."""

    def __init__(self):
        super().__init__(status_code=401, detail="Invalid or expired token")


def verified_user_id(token: str):
    """The user ID of a validly signed app sign-in token, else None. Checked against Supabase's cached
    signing keys (no per-request call to Supabase) and never raises, so a rate limiter can key on it
    without trusting the header."""
    if not token or len(token) > 4096 or is_oauth_client_token(token):
        return None
    try:
        return _verify_locally(token)
    except Exception:  # any token that can't be verified counts against its address instead
        return None


def get_user_id(authorization: str) -> str:
    """
    Extract and verify user ID from a Supabase Bearer token.
    Checks the signature locally (no network call per request); asks Supabase only
    when the token uses a legacy algorithm or the signing keys can't be fetched.
    """
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid authorization header")

    token = authorization[7:].strip()
    if not token or len(token) > 4096:
        raise HTTPException(status_code=401, detail="Invalid token")
    reject_oauth_client_token(token)

    try:
        user_id = _verify_locally(token)
    except jwt.ExpiredSignatureError:  # PyJWT checks the signature before the expiry, so this token was really ours
        raise TokenExpired()
    except jwt.InvalidTokenError as e:
        logger.info("Rejected token: %s", e)
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    if user_id:
        current_user_id.set(user_id)
        return user_id

    try:
        supabase = get_auth_supabase()
        result = supabase.auth.get_user(token)
        if not result.user:
            raise HTTPException(status_code=401, detail="Invalid token")
        current_user_id.set(result.user.id)
        return result.user.id
    except (AuthApiError, AuthInvalidJwtError) as e:
        logger.info("Token verification failed: %s", e)
        raise HTTPException(status_code=401, detail="Invalid or expired token")

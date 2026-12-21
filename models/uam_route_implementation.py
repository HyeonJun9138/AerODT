"""Binding of the delivered route model to its audited NumPy implementation."""
IMPLEMENTATION_VERSION = 2
IMPLEMENTATION_FILE = "intelligence/prediction/uam/uam_route_model.py"

# V1 stored a path as part of its proof. Never resolve this identifier on disk.
_V1_ID = "ai_pnp/uam_route_model.py"
_V1_DIGESTS = (
    "28cc9a572429b49bf08ec4928ed93686d9b54b2a0ca5cb4f5b70cbbbe0682923",  # LF
    "1e600c0c7cd6bd2260a3776e301f4cb56ff43615e0e29d4775de3bc76a95f319",  # CRLF
)
# Only this review of the relocation may reuse a V1 validation.
_RELOCATED_DIGEST = "debeba7afa217cf2c2243c98e26be9fc67f050af4fa001e82e06df88367cd817"


def matches_implementation(proof, digest):
    version = proof.get("implementation_version", 1)
    if type(version) is not int:
        return False
    if version == IMPLEMENTATION_VERSION:
        return (proof.get("implementation_file") == IMPLEMENTATION_FILE
                and proof.get("implementation_sha256") == digest)
    return (version == 1 and digest == _RELOCATED_DIGEST
            and proof.get("implementation_file") == _V1_ID
            and proof.get("implementation_sha256") in _V1_DIGESTS)

"""Generate a private development CA and SAN leaf using Moto's existing dependency."""
import datetime
import ipaddress
import pathlib
import os
import sys
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID

root = pathlib.Path('/certs')
root.mkdir(parents=True, exist_ok=True)
if '--permissions-only' in sys.argv:
    os.chown(root / 'server.key', 1000, 1000)
    (root / 'server.key').chmod(0o600)
    print('Server key readable only by the storage UID; CA key unchanged')
    raise SystemExit(0)
if any(root.glob('*')):
    raise SystemExit('Certificate directory must be empty; retain old certificates for rollback')
now = datetime.datetime.now(datetime.timezone.utc)
ca_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'Renyqo local runtime CA')])
ca = (x509.CertificateBuilder().subject_name(ca_name).issuer_name(ca_name)
      .public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
      .not_valid_before(now - datetime.timedelta(minutes=5))
      .not_valid_after(now + datetime.timedelta(days=365))
      .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
      .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
      .add_extension(x509.KeyUsage(False, False, False, False, False, True, True, False, False), critical=True)
      .sign(ca_key, hashes.SHA256()))
key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
names = ['localhost', 'moto', 'storage', 'sqs.eu-central-1.amazonaws.com',
         's3.eu-central-1.amazonaws.com', 'renyqo-local-documents.s3.eu-central-1.amazonaws.com']
for index, argument in enumerate(sys.argv[1:], 1):
    if argument == '--dns-name':
        name = sys.argv[index + 1]
        if not name or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789.-' for c in name):
            raise SystemExit('Invalid additional certificate DNS name')
        names.append(name)
leaf = (x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'Renyqo local emulator')]))
        .issuer_name(ca_name).public_key(key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=90))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(n) for n in names] +
                       [x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]), critical=False)
        .sign(ca_key, hashes.SHA256()))
for name, value in [('ca', ca), ('server', leaf)]:
    (root / (name + '.crt')).write_bytes(value.public_bytes(serialization.Encoding.PEM))
for name, value in [('ca', ca_key), ('server', key)]:
    target = root / (name + '.key')
    target.write_bytes(value.private_bytes(serialization.Encoding.PEM,
                       serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    target.chmod(0o600)
    if name == 'server':
        os.chown(target, 1000, 1000)
print('Local CA and SAN leaf generated; keys stay in the ignored runtime directory')

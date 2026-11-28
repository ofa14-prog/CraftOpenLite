"""Read and write Chromium .pak resource files (format version 5).

Used by rebrand.py to change the product name in the locale packs and to
swap the product logo in the scale-factor packs of a stock Chromium build.
"""
import struct


def read(path):
    """Return (encoding, {id: bytes}, {alias_id: target_id})."""
    data = open(path, 'rb').read()
    version = struct.unpack('<I', data[:4])[0]
    if version != 5:
        raise ValueError(f'{path}: pak version {version} is not supported')
    encoding, count, alias_count = struct.unpack('<BxxxHH', data[4:12])
    off = 12
    entries = [struct.unpack('<HI', data[off + i * 6: off + i * 6 + 6]) for i in range(count + 1)]
    resources = {}
    for i in range(count):
        rid, start = entries[i]
        resources[rid] = data[start:entries[i + 1][1]]
    off += (count + 1) * 6
    aliases = {}
    for i in range(alias_count):
        rid, index = struct.unpack('<HH', data[off + i * 4: off + i * 4 + 4])
        aliases[rid] = entries[index][0]
    return encoding, resources, aliases


def write(path, encoding, resources, aliases):
    ids = sorted(resources)
    index_of = {rid: i for i, rid in enumerate(ids)}
    header = struct.pack('<IBxxxHH', 5, encoding, len(ids), len(aliases))
    table_size = (len(ids) + 1) * 6 + len(aliases) * 4
    offset = len(header) + table_size
    table = b''
    body = b''
    for rid in ids:
        table += struct.pack('<HI', rid, offset + len(body))
        body += resources[rid]
    table += struct.pack('<HI', 0, offset + len(body))
    for rid in sorted(aliases):
        table += struct.pack('<HH', rid, index_of[aliases[rid]])
    with open(path, 'wb') as f:
        f.write(header + table + body)

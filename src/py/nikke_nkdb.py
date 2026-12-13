"""Read and write the NKDB v1 format documented by Hiro420/NikkeTools (CatalogDecryptor)."""

import sqlite3
import struct
import zlib
from contextlib import closing, contextmanager

from Crypto.Cipher import AES

MAX_DATABASE_BYTES = 512 * 1024**2


@contextmanager
def open_database(path):
    with path.open("rb") as source:
        header = source.read(32)
        if header.startswith(b"SQLite format 3\0"):
            source.seek(0)
            database = source.read(MAX_DATABASE_BYTES + 1)
            if len(database) > MAX_DATABASE_BYTES:
                raise ValueError("oversized SQLite database")
        else:
            if len(header) != 32:
                raise ValueError("truncated NKDB header")
            magic, version, key, segment_size, count = struct.unpack(">4sI16sII", header)
            if magic != b"NKDB" or version != 1:
                raise ValueError("expected an NKDB version 1 database")
            if not segment_size or not count or segment_size * count > MAX_DATABASE_BYTES:
                raise ValueError("invalid or oversized NKDB segment layout")
            width = 4
            table = source.read((count + 1) * width)
            if len(table) != (count + 1) * width:
                raise ValueError("truncated NKDB offset table")
            offsets = struct.unpack(f">{count + 1}I", table)
            source.seek(0, 2)
            if offsets[0] < 32 + len(table) or offsets[-1] > source.tell():
                raise ValueError("NKDB offsets exceed file bounds")
            database = bytearray()
            for index, (start, end) in enumerate(zip(offsets, offsets[1:])):
                if end <= start:
                    raise ValueError("NKDB offsets are out of order")
                source.seek(start)
                iv = struct.pack("<II8x", index, start)
                compressed = AES.new(key, AES.MODE_OFB, iv=iv).decrypt(source.read(end - start))
                decoder = zlib.decompressobj()
                segment = decoder.decompress(compressed, segment_size + 1)
                if not decoder.eof or len(segment) > segment_size:
                    raise ValueError("invalid NKDB compressed segment")
                database.extend(segment)
    if not database.startswith(b"SQLite format 3\0"):
        raise ValueError("decoded NKDB payload is not SQLite")
    with closing(sqlite3.connect(":memory:")) as connection:
        connection.deserialize(bytes(database))
        connection.execute("PRAGMA trusted_schema = OFF")
        connection.execute("PRAGMA query_only = ON")
        yield connection


def rebuild_nkdb(template, database, target):
    with template.open("rb") as original:
        magic, version, key, segment_size, _ = struct.unpack(">4sI16sII", original.read(32))
    if magic != b"NKDB" or version != 1 or not segment_size:
        raise ValueError("expected NKDB v1 with a valid segment size")
    size = database.stat().st_size
    count = (size + segment_size - 1) // segment_size
    if not count or count * segment_size > MAX_DATABASE_BYTES:
        raise ValueError("unsupported database size")
    with database.open("rb") as source, target.open("wb") as output:
        output.write(struct.pack(">4sI16sII", magic, version, key, segment_size, count))
        output.write(bytes(4 * (count + 1)))
        offsets = []
        for index in range(count):
            offset = output.tell()
            offsets.append(offset)
            iv = struct.pack("<II8x", index, offset)
            compressed = zlib.compress(source.read(segment_size))
            output.write(AES.new(key, AES.MODE_OFB, iv=iv).encrypt(compressed))
        offsets.append(output.tell())
        output.seek(32)
        output.write(struct.pack(f">{len(offsets)}I", *offsets))

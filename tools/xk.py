#!/usr/bin/env python3
"""Print the xk key of a French line: python3 tools/xk.py "<texte x exact>"."""
import sys, zlib
print(format(zlib.crc32(sys.argv[1].encode("utf-8")), "08x"))

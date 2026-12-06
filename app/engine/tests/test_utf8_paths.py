"""Windows 비-UTF-8 로캘에서도 UTF-8 데이터 파일을 읽어야 한다."""
import json
import os
from pathlib import Path
import subprocess
import sys

ENGINE_DIR = Path(__file__).resolve().parents[1]


def test_floor_resolver_reads_korean_names_with_non_utf8_locale(tmp_path):
    floors = tmp_path / 'floors.json'
    floors.write_text(
        json.dumps([{'id': 372, 'name': '벼렐진 엄차열_B1', 'rect': [0, 0, 10, 10]}], ensure_ascii=False),
        encoding='utf-8',
    )
    code = (
        'import sys\n'
        'from matcher import FloorResolver\n'
        'resolver = FloorResolver(sys.argv[1], sys.argv[2], None)\n'
        'assert len(resolver.floors) == 1\n'
    )
    env = {
        **os.environ,
        'PYTHONUTF8': '0',
        'PYTHONCOERCECLOCALE': '0',
        'LC_ALL': 'C',
        'LANG': 'C',
    }
    result = subprocess.run(
        [sys.executable, '-c', code, str(floors), str(tmp_path)],
        cwd=ENGINE_DIR,
        env=env,
        capture_output=True,
        text=True,
        encoding='utf-8',
        timeout=60,
    )
    assert result.returncode == 0, result.stderr

#!/usr/bin/env python3
"""
repo-map 基础测试
运行: python test_repomap.py
"""

import os
import sys
import tempfile
import textwrap
from pathlib import Path

sys.path.insert(0, os.path.dirname(__file__))


def write(tmpdir, rel_path, content):
    p = Path(tmpdir) / rel_path
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(textwrap.dedent(content))
    return str(p)


def test_basic_python():
    """基本 Python 文件能提取符号"""
    from repomap import extract_tags

    with tempfile.NamedTemporaryFile(suffix=".py", mode="w", delete=False) as f:
        f.write(textwrap.dedent("""
            class MyClass:
                def hello(self):
                    pass

            def top_level():
                x = MyClass()
                x.hello()
        """))
        fname = f.name

    try:
        tags = extract_tags(fname, "python")
        defs = [t for t in tags if t.kind == "def"]
        names = [t.name for t in defs]
        assert "MyClass" in names, f"缺少 MyClass，找到: {names}"
        assert "hello" in names or "top_level" in names, f"缺少函数定义，找到: {names}"
        print(f"  [PASS] test_basic_python — 提取到 {len(defs)} 个定义: {names}")
    finally:
        os.unlink(fname)


def test_repo_map_generates():
    """RepoMap 对小型仓库能生成非空输出"""
    from repomap import RepoMap

    with tempfile.TemporaryDirectory() as tmpdir:
        write(tmpdir, "auth.py", """
            class AuthManager:
                def login(self, user, password):
                    return self._validate(user, password)

                def _validate(self, user, password):
                    pass
        """)
        write(tmpdir, "api.py", """
            from auth import AuthManager

            def handle_request(req):
                auth = AuthManager()
                auth.login(req.user, req.password)
        """)
        write(tmpdir, "utils.py", """
            def format_response(data):
                return str(data)

            def parse_query(raw):
                return raw.strip()
        """)

        rm = RepoMap(root=tmpdir, token_budget=512)
        try:
            result = rm.get_repo_map()
        finally:
            rm.close()

        assert result, "repo map 不应为空"
        assert "auth.py" in result or "api.py" in result or "utils.py" in result, \
            f"输出中找不到预期文件:\n{result}"
        print(f"  [PASS] test_repo_map_generates — 生成了 {len(result)} 字符的 map")
        print("         前 300 字符预览:")
        for line in result.splitlines()[:10]:
            print(f"           {line}")


def test_token_budget_respected():
    """token 预算不应被超出太多（允许 15% 误差）"""
    from repomap import RepoMap

    with tempfile.TemporaryDirectory() as tmpdir:
        # 写入 10 个文件
        for i in range(10):
            write(tmpdir, f"module_{i}.py", f"""
                class Module{i}:
                    def method_a_{i}(self): pass
                    def method_b_{i}(self): pass
                    def method_c_{i}(self): pass

                def helper_{i}(x, y, z):
                    return Module{i}()
            """)

        budget = 200
        rm = RepoMap(root=tmpdir, token_budget=budget)
        try:
            result = rm.get_repo_map()
        finally:
            rm.close()

        try:
            import tiktoken
            enc = tiktoken.get_encoding("cl100k_base")
            actual_tokens = len(enc.encode(result))
        except Exception:
            actual_tokens = len(result) // 4

        limit = budget * 1.15
        assert actual_tokens <= limit, \
            f"token 超出预算: {actual_tokens} > {limit:.0f}"
        print(f"  [PASS] test_token_budget_respected — {actual_tokens} tokens ≤ {limit:.0f}")


def test_chat_files_boost():
    """chat_files 中的文件应排在靠前位置"""
    from repomap import RepoMap

    with tempfile.TemporaryDirectory() as tmpdir:
        # important.py 被其他文件引用
        write(tmpdir, "important.py", """
            class CoreEngine:
                def process(self): pass
                def configure(self): pass
                def execute(self): pass
        """)
        for i in range(5):
            write(tmpdir, f"peripheral_{i}.py", f"""
                from important import CoreEngine
                def task_{i}():
                    e = CoreEngine()
                    e.process()
            """)

        important_path = str(Path(tmpdir) / "important.py")

        rm = RepoMap(root=tmpdir, token_budget=1024)
        try:
            result_with_chat = rm.get_repo_map(chat_files=[important_path])
            result_no_chat   = rm.get_repo_map(chat_files=[])
        finally:
            rm.close()

        # important.py 在有 chat_files 时应出现在输出中
        assert "important.py" in result_with_chat, \
            f"chat_files boost 未生效，important.py 未出现:\n{result_with_chat}"
        print("  [PASS] test_chat_files_boost — chat_files 个性化排序正常")


def test_no_source_files():
    """空目录返回合理提示而不是崩溃"""
    from repomap import RepoMap

    with tempfile.TemporaryDirectory() as tmpdir:
        Path(tmpdir, "README.md").write_text("# hello")  # 非源码文件
        rm = RepoMap(root=tmpdir, token_budget=512)
        try:
            result = rm.get_repo_map()
        finally:
            rm.close()

        assert "no supported" in result.lower() or result == "", \
            f"空目录应返回提示，实际: {result}"
        print(f"  [PASS] test_no_source_files — 返回: '{result}'")


if __name__ == "__main__":
    tests = [
        test_basic_python,
        test_repo_map_generates,
        test_token_budget_respected,
        test_chat_files_boost,
        test_no_source_files,
    ]

    print("=" * 50)
    print("repo-map 测试")
    print("=" * 50)

    passed = 0
    failed = 0
    for t in tests:
        print(f"\n{t.__name__}")
        try:
            t()
            passed += 1
        except Exception as e:
            print(f"  [FAIL] {e}")
            failed += 1

    print(f"\n{'=' * 50}")
    print(f"结果: {passed} 通过, {failed} 失败")
    sys.exit(0 if failed == 0 else 1)

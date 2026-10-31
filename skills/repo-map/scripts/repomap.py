#!/usr/bin/env python3
"""
Repo Map - 基于 tree-sitter + PageRank 的代码仓库符号地图生成器

用途：在修改代码前快速定位相关文件，配合知识图谱（graphify）评估影响范围。
输出按文件重要性排序的符号列表，控制在指定 token 预算内。
"""

import os
import sys
import math
import sqlite3
import hashlib
from pathlib import Path
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Optional

# ---------------------------------------------------------------------------
# 依赖检查与自动安装
# ---------------------------------------------------------------------------

def _ensure_deps():
    missing = []
    try:
        import tree_sitter_languages
    except ImportError:
        missing.append("tree-sitter-languages")
    try:
        import networkx
    except ImportError:
        missing.append("networkx")
    try:
        import tiktoken
    except ImportError:
        missing.append("tiktoken")

    if missing:
        print(f"[repo-map] 安装依赖: {', '.join(missing)}", file=sys.stderr)
        import subprocess
        subprocess.check_call(
            [sys.executable, "-m", "pip", "install", "-q"] + missing
        )

_ensure_deps()

import networkx as nx
import tiktoken
from tree_sitter_languages import get_language, get_parser

# ---------------------------------------------------------------------------
# 支持的语言映射
# ---------------------------------------------------------------------------

LANG_MAP = {
    ".py":   "python",
    ".js":   "javascript",
    ".jsx":  "javascript",
    ".ts":   "typescript",
    ".tsx":  "tsx",
    ".go":   "go",
    ".rs":   "rust",
    ".java": "java",
    ".c":    "c",
    ".cpp":  "cpp",
    ".cc":   "cpp",
    ".rb":   "ruby",
    ".cs":   "c_sharp",
    ".kt":   "kotlin",
    ".swift":"swift",
    ".php":  "php",
    ".lua":  "lua",
}

# tree-sitter 查询：提取定义和引用
# 每种语言可以有不同的查询，这里用通用模式
QUERIES = {
    "python": """
        (function_definition name: (identifier) @def.function)
        (class_definition name: (identifier) @def.class)
        (identifier) @ref
    """,
    "javascript": """
        (function_declaration name: (identifier) @def.function)
        (class_declaration name: (identifier) @def.class)
        (method_definition name: (property_identifier) @def.method)
        (identifier) @ref
    """,
    "typescript": """
        (function_declaration name: (identifier) @def.function)
        (class_declaration name: (identifier) @def.class)
        (method_definition name: (property_identifier) @def.method)
        (interface_declaration name: (type_identifier) @def.interface)
        (identifier) @ref
    """,
    "go": """
        (function_declaration name: (identifier) @def.function)
        (method_declaration name: (field_identifier) @def.method)
        (type_declaration (type_spec name: (type_identifier) @def.type))
        (identifier) @ref
    """,
    "rust": """
        (function_item name: (identifier) @def.function)
        (struct_item name: (type_identifier) @def.struct)
        (enum_item name: (type_identifier) @def.enum)
        (impl_item type: (type_identifier) @def.impl)
        (identifier) @ref
    """,
    "java": """
        (method_declaration name: (identifier) @def.method)
        (class_declaration name: (identifier) @def.class)
        (interface_declaration name: (identifier) @def.interface)
        (identifier) @ref
    """,
}

# 默认通用查询（fallback）
DEFAULT_QUERY = """
    (identifier) @ref
"""

# ---------------------------------------------------------------------------
# 数据结构
# ---------------------------------------------------------------------------

@dataclass
class Tag:
    file: str
    name: str
    kind: str        # "def" 或 "ref"
    line: int
    tag_type: str    # "function", "class", "method" 等


@dataclass
class FileInfo:
    path: str
    mtime: float
    tags: list = field(default_factory=list)


# ---------------------------------------------------------------------------
# Tag 缓存（SQLite，基于文件 mtime）
# ---------------------------------------------------------------------------

class TagCache:
    def __init__(self, cache_path: str):
        self.conn = sqlite3.connect(cache_path)
        self._init_db()

    def _init_db(self):
        self.conn.execute("""
            CREATE TABLE IF NOT EXISTS tag_cache (
                file_hash TEXT PRIMARY KEY,
                mtime REAL,
                tags_json TEXT
            )
        """)
        self.conn.commit()

    def _key(self, filepath: str, mtime: float) -> str:
        return hashlib.md5(f"{filepath}:{mtime}".encode()).hexdigest()

    def get(self, filepath: str, mtime: float):
        import json
        key = self._key(filepath, mtime)
        row = self.conn.execute(
            "SELECT tags_json FROM tag_cache WHERE file_hash = ?", (key,)
        ).fetchone()
        if row:
            return [Tag(**t) for t in json.loads(row[0])]
        return None

    def set(self, filepath: str, mtime: float, tags: list):
        import json
        key = self._key(filepath, mtime)
        tags_json = json.dumps([t.__dict__ for t in tags])
        self.conn.execute(
            "INSERT OR REPLACE INTO tag_cache VALUES (?, ?, ?)",
            (key, mtime, tags_json)
        )
        self.conn.commit()

    def close(self):
        self.conn.close()


# ---------------------------------------------------------------------------
# 核心：从文件提取 Tags
# ---------------------------------------------------------------------------

def extract_tags(filepath: str, lang: str) -> list:
    """用 tree-sitter 解析文件，提取定义和引用 tags。"""
    try:
        code = Path(filepath).read_bytes()
    except (IOError, OSError):
        return []

    try:
        parser = get_parser(lang)
        tree = parser.parse(code)
    except Exception:
        return []

    query_str = QUERIES.get(lang, DEFAULT_QUERY)
    tags = []

    try:
        language = get_language(lang)
        query = language.query(query_str)
        captures = query.captures(tree.root_node)
    except Exception:
        return []

    for node, capture_name in captures:
        name = code[node.start_byte:node.end_byte].decode("utf-8", errors="replace")
        line = node.start_point[0] + 1

        if capture_name.startswith("def."):
            tag_type = capture_name[4:]  # "function", "class", etc.
            tags.append(Tag(
                file=filepath,
                name=name,
                kind="def",
                line=line,
                tag_type=tag_type,
            ))
        elif capture_name == "ref":
            # 跳过太短的标识符（避免噪音）
            if len(name) >= 2:
                tags.append(Tag(
                    file=filepath,
                    name=name,
                    kind="ref",
                    line=line,
                    tag_type="ref",
                ))

    return tags


# ---------------------------------------------------------------------------
# 核心：PageRank 排序
# ---------------------------------------------------------------------------

def rank_files(
    all_tags: list,
    chat_files: list,
    mentioned_idents: list,
) -> dict:
    """
    构建文件依赖图，用 PageRank 计算每个文件的重要性。
    返回 {filepath: score} 字典。
    """
    chat_files_set = set(chat_files)
    mentioned_set = set(mentioned_idents)

    # 建立符号 → 定义文件的映射
    defines = defaultdict(set)
    for tag in all_tags:
        if tag.kind == "def":
            defines[tag.name].add(tag.file)

    # 只保留在 5 个以下文件中定义的符号（避免通用符号主导）
    unique_defines = {
        name: files
        for name, files in defines.items()
        if len(files) <= 5
    }

    # 构建有向图
    G = nx.MultiDiGraph()

    # 确保所有文件都是节点
    all_files = set(tag.file for tag in all_tags)
    for f in all_files:
        G.add_node(f)

    for tag in all_tags:
        if tag.kind != "ref":
            continue
        if tag.name not in unique_defines:
            continue

        # 计算边权重
        mul = 1.0

        # 来自 chat 文件的引用，权重 ×50
        if tag.file in chat_files_set:
            mul *= 50

        # 当前对话提到的标识符，权重 ×10
        if tag.name in mentioned_set:
            mul *= 10

        # 长命名（≥8字符）权重 ×10
        name = tag.name
        is_long = len(name) >= 8
        is_snake = "_" in name and not name.startswith("_")
        is_camel = any(c.isupper() for c in name[1:])
        if is_long and (is_snake or is_camel):
            mul *= 10

        # 私有符号（下划线开头）权重 ×0.1
        if name.startswith("_"):
            mul *= 0.1

        # 引用频率用平方根缩放，防止高频符号主导
        weight = math.sqrt(mul)

        for def_file in unique_defines[tag.name]:
            if def_file != tag.file:  # 跳过自引用
                G.add_edge(tag.file, def_file, weight=weight)

    if G.number_of_nodes() == 0:
        return {}

    # 个性化向量：chat 文件和路径中包含提到标识符的文件得到提升
    personalization = {}
    for f in G.nodes():
        score = 1.0
        if f in chat_files_set:
            score += 10.0
        for ident in mentioned_set:
            if ident.lower() in f.lower():
                score += 5.0
        personalization[f] = score

    try:
        ranks = nx.pagerank(G, personalization=personalization, weight="weight")
    except Exception:
        # 图可能没有边，退回均匀分布
        ranks = {f: 1.0 / len(G.nodes()) for f in G.nodes()}

    return ranks


# ---------------------------------------------------------------------------
# 核心：渲染 Repo Map 文本
# ---------------------------------------------------------------------------

def render_map(ranked_files: list, all_tags: list, root: str) -> str:
    """将排序后的文件列表渲染成 repo map 文本。"""
    # 按文件分组 def tags
    file_defs = defaultdict(list)
    for tag in all_tags:
        if tag.kind == "def":
            file_defs[tag.file].append(tag)

    lines = []
    for filepath in ranked_files:
        rel_path = os.path.relpath(filepath, root)
        defs = file_defs.get(filepath, [])

        if defs:
            lines.append(f"{rel_path}:")
            # 按行号排序
            for tag in sorted(defs, key=lambda t: t.line):
                lines.append(f"  {tag.tag_type} {tag.name}  (line {tag.line})")
        else:
            lines.append(f"{rel_path}")

    return "\n".join(lines)


# ---------------------------------------------------------------------------
# 主类：RepoMap
# ---------------------------------------------------------------------------

class RepoMap:
    def __init__(
        self,
        root: str = ".",
        token_budget: int = 1024,
        cache_path: Optional[str] = None,
    ):
        self.root = os.path.abspath(root)
        self.token_budget = token_budget
        self.cache_path = cache_path or os.path.join(self.root, ".repomap_cache.db")

        try:
            self._enc = tiktoken.get_encoding("cl100k_base")
        except Exception:
            self._enc = None

        try:
            self._cache = TagCache(self.cache_path)
        except Exception:
            self._cache = None

    def _count_tokens(self, text: str) -> int:
        if self._enc:
            return len(self._enc.encode(text))
        # fallback: 粗略估算
        return len(text) // 4

    def _collect_files(self) -> list:
        """收集仓库中所有支持的源文件。"""
        files = []
        skip_dirs = {
            ".git", ".svn", "node_modules", "__pycache__", ".venv",
            "venv", "env", "dist", "build", ".next", "target",
        }
        for dirpath, dirnames, filenames in os.walk(self.root):
            # 跳过不需要的目录
            dirnames[:] = [d for d in dirnames if d not in skip_dirs]
            for fname in filenames:
                ext = os.path.splitext(fname)[1].lower()
                if ext in LANG_MAP:
                    files.append(os.path.join(dirpath, fname))
        return files

    def _get_tags(self, filepath: str) -> list:
        """获取文件的 tags，优先从缓存读取。"""
        try:
            mtime = os.path.getmtime(filepath)
        except OSError:
            return []

        if self._cache:
            cached = self._cache.get(filepath, mtime)
            if cached is not None:
                return cached

        ext = os.path.splitext(filepath)[1].lower()
        lang = LANG_MAP.get(ext)
        if not lang:
            return []

        tags = extract_tags(filepath, lang)

        if self._cache:
            self._cache.set(filepath, mtime, tags)

        return tags

    def get_repo_map(
        self,
        chat_files: Optional[list] = None,
        mentioned_idents: Optional[list] = None,
    ) -> str:
        """
        生成 repo map。

        chat_files: 当前对话中已打开的文件列表（绝对路径）
        mentioned_idents: 当前对话中提到的标识符列表
        """
        chat_files = chat_files or []
        mentioned_idents = mentioned_idents or []

        # 1. 收集所有文件
        all_files = self._collect_files()
        if not all_files:
            return "(no supported source files found)"

        # 2. 提取所有 tags
        all_tags = []
        for f in all_files:
            all_tags.extend(self._get_tags(f))

        if not all_tags:
            return "(no symbols extracted)"

        # 3. PageRank 排序
        ranks = rank_files(all_tags, chat_files, mentioned_idents)

        # 4. 按分数排序文件
        ranked = sorted(
            all_files,
            key=lambda f: ranks.get(f, 0.0),
            reverse=True,
        )

        # 5. 二分搜索：在 token 预算内找最大文件集合
        best = self._fit_to_budget(ranked, all_tags)

        # 6. 渲染
        return render_map(best, all_tags, self.root)

    def _fit_to_budget(self, ranked_files: list, all_tags: list) -> list:
        """二分搜索找到 token 预算内能容纳的最多文件。"""
        if not ranked_files:
            return []

        lo, hi = 1, len(ranked_files)
        best = ranked_files[:1]

        while lo <= hi:
            mid = (lo + hi) // 2
            candidate = ranked_files[:mid]
            text = render_map(candidate, all_tags, self.root)
            tokens = self._count_tokens(text)

            if tokens <= self.token_budget * 1.15:
                best = candidate
                lo = mid + 1
            else:
                hi = mid - 1

        return best

    def close(self):
        if self._cache:
            self._cache.close()


# ---------------------------------------------------------------------------
# CLI 入口
# ---------------------------------------------------------------------------

def main():
    import argparse

    parser = argparse.ArgumentParser(
        description="生成代码仓库的符号级 repo map（基于 tree-sitter + PageRank）"
    )
    parser.add_argument(
        "root", nargs="?", default=".",
        help="仓库根目录（默认：当前目录）"
    )
    parser.add_argument(
        "--tokens", type=int, default=1024,
        help="token 预算上限（默认：1024）"
    )
    parser.add_argument(
        "--chat-files", nargs="*", default=[],
        help="当前对话中的文件（绝对路径），用于个性化排序"
    )
    parser.add_argument(
        "--idents", nargs="*", default=[],
        help="对话中提到的标识符，用于提升相关文件权重"
    )
    parser.add_argument(
        "--no-cache", action="store_true",
        help="禁用 tag 缓存"
    )
    args = parser.parse_args()

    cache_path = None if args.no_cache else None  # 默认路径

    rm = RepoMap(
        root=args.root,
        token_budget=args.tokens,
        cache_path=cache_path,
    )

    try:
        result = rm.get_repo_map(
            chat_files=args.chat_files,
            mentioned_idents=args.idents,
        )
        print(result)
    finally:
        rm.close()


if __name__ == "__main__":
    main()

"""在 CI 恢复缓存之后、第一次编译之前执行。只检查工作区，不删除任何文件。"""

import os
from pathlib import Path


def check(root, env):
    # Release 由标签或手动触发，即使调用同一份工作流也不能恢复普通分支的编译缓存。
    event = env["GITHUB_EVENT_NAME"]
    enabled = event == "pull_request" or (
        event == "push" and env["GITHUB_REF_TYPE"] == "branch"
    )
    if env["SCX_CI_CACHE"].lower() != str(enabled).lower() or env["SCX_RESTORE_STEP"] != (
        "success" if enabled else "skipped"
    ):
        raise RuntimeError("缓存开关或恢复步骤与触发方式不符")

    expected = {p.parent.relative_to(root).as_posix() for p in root.glob("native/*/Cargo.lock")}
    actual = set(env["SCX_CARGO_WORKSPACES"].split())
    if not expected or actual != expected:
        raise RuntimeError(f"请同步工作流中的 Cargo 工作区 {sorted(expected ^ actual)}")

    # 允许依赖的 deps、build 和指纹文件。验证没有把上一轮应用当作本次提交的构建结果。
    for workspace in sorted(actual):
        target = root / workspace / "target"
        for folder in ("distribution", "dist", "sidecar", "release/bundle"):
            if any(p.is_file() for p in (target / folder).rglob("*")):
                raise RuntimeError(f"缓存中混入分发产物 {workspace}/target/{folder}")
        for binary in ("cx", "superconnectx", "scx-capture", "scx-terminal"):
            for suffix in ("", ".exe"):
                if (target / "release" / (binary + suffix)).exists():
                    raise RuntimeError(f"缓存中混入本仓库的程序 {binary + suffix}")
    print(f"已检查 {len(actual)} 个 Cargo 工作区，缓存策略与旧产物隔离通过")


if __name__ == "__main__":
    check(Path(__file__).resolve().parents[2], os.environ)

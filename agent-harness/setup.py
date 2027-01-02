from setuptools import find_namespace_packages, setup

setup(
    name="cli-anything-afm",
    version="1.0.0",
    author="cli-anything contributors",
    description="CLI harness for A File Manager (AFM) browse, work groups, and pinned tabs.",
    packages=find_namespace_packages(include=["cli_anything.*"]),
    python_requires=">=3.10",
    install_requires=[
        "click>=8.0.0",
        "prompt-toolkit>=3.0.0",
    ],
    extras_require={
        "dev": [
            "pytest>=7.0.0",
        ],
    },
    entry_points={
        "console_scripts": [
            "cli-anything-afm=cli_anything.afm.afm_cli:main",
        ],
    },
    package_data={
        "cli_anything.afm": [
            "README.md",
            "skills/SKILL.md",
            "tests/TEST.md",
        ],
    },
    include_package_data=True,
    zip_safe=False,
)

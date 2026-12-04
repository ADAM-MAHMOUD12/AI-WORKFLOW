import re

import main


def test_openfilm_writer_builds_one_sequential_scene_track(tmp_path):
    project = main.OpenFilmProjectSource.model_validate({
        "title": "OpenFilm test",
        "width": 1920,
        "height": 1080,
        "duration": 10,
        "film_html": """<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>window.film = { duration: 10, frame(t) {} };</script>
<section><iframe src="scene-01.html#t=0,5"></iframe><iframe src="scene-02.html#t=0,5"></iframe></section>
<section><iframe src="scene-01.html#t=0,5"></iframe><iframe src="scene-02.html#t=5,10"></iframe></section>
</body></html>""",
        "scenes": [
            {"file": "scene-01.html", "duration": 5, "html": "<!doctype html><html><head><meta charset='utf-8'></head><body><main>Scene one content.</main></body></html>"},
            {"file": "scene-02.html", "duration": 5, "html": "<!doctype html><html><head><meta charset='utf-8'></head><body><main>Scene two content.</main></body></html>"},
        ],
    })

    main.write_openfilm_project_files(tmp_path, project)

    film_html = (tmp_path / "film.html").read_text(encoding="utf-8")
    assert "<script" not in film_html.lower()
    assert '<meta name="viewport" content="width=1920, height=1080">' in film_html
    sections = re.findall(r"<section\b[^>]*>([\s\S]*?)</section\s*>", film_html, re.IGNORECASE)
    assert len(sections) == 1
    assert sections[0].count("<iframe") == 2
    assert 'src="scene-01.html#t=0,5.000" at="0.000"' in sections[0]
    assert 'src="scene-02.html#t=0,5.000" at="5.000"' in sections[0]


def test_openfilm_writer_discards_non_track_body_markup(tmp_path):
    project = main.OpenFilmProjectSource.model_validate({
        "title": "OpenFilm wrapper repair",
        "width": 1920,
        "height": 1080,
        "duration": 5,
        "film_html": """<!doctype html><html><head><meta charset="utf-8">
<style>body{display:flex;padding:40px}.film-container{width:1280px}iframe{transform:scale(.6)}</style>
</head><body><section><iframe src="scene-01.html#t=0,5"></iframe></section>
<div class="film-container"><p>Not part of the OpenFilm timeline</p></div></body></html>""",
        "scenes": [
            {"file": "scene-01.html", "duration": 5, "html": "<!doctype html><html><head><meta charset='utf-8'></head><body><main>Scene content.</main></body></html>"},
        ],
    })

    main.write_openfilm_project_files(tmp_path, project)

    film_html = (tmp_path / "film.html").read_text(encoding="utf-8")
    assert "<div" not in film_html.lower()
    assert "<style" not in film_html.lower()
    assert "film-container" not in film_html
    sections = re.findall(r"<section\b[^>]*>([\s\S]*?)</section\s*>", film_html, re.IGNORECASE)
    assert len(sections) == 1
    assert sections[0].count("<iframe") == 1


def test_scene_sanitizer_preserves_ai_frame_without_adding_a_second_one():
    html = """<!doctype html><html><head></head><body><main id="scene"></main>
<script>window.film = { duration: 12, frame(t) { document.querySelector('#scene').textContent = t; } };</script>
</body></html>"""

    sanitized = main.sanitize_openfilm_scene_html(html, 1920, 1080, 8)

    assert sanitized.count("window.film=") == 1
    assert "frame(t)" in sanitized
    assert "duration:8.000" in sanitized
    assert "--time" not in sanitized


def test_scene_sanitizer_removes_old_overwriting_fallback():
    html = """<!doctype html><html><head></head><body>
<script>window.film={duration:10,frame(t){document.body.dataset.time=t;}};</script>
<script>window.film={duration:10,width:1920,height:1080,frame(t){document.documentElement.style.setProperty('--time',String(t));}};</script>
</body></html>"""

    sanitized = main.sanitize_openfilm_scene_html(html, 1920, 1080, 10)

    assert sanitized.count("window.film=") == 1
    assert "document.body.dataset.time=t" in sanitized

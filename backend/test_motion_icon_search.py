import main


def test_motion_icon_search_expands_natural_language_queries():
    cases = {
        "solar panel icon": {"solar energy", "solar", "panel"},
        "battery storage icon": {"battery", "energy storage"},
        "house with electricity icon": {"home electricity", "lightning"},
        "ألواح الطاقة الشمسية": {"solar energy", "solar"},
    }

    for query, expected in cases.items():
        variants = main._motion_iconify_search_queries(query)
        assert variants[0] == {
            "solar panel icon": "solar panel",
            "battery storage icon": "battery storage",
            "house with electricity icon": "house electricity",
            "ألواح الطاقة الشمسية": "solar energy",
        }[query]
        assert expected.issubset(set(variants))


def test_motion_icon_search_ranks_icons_matching_all_requested_concepts():
    query = "house with electricity icon"

    assert main._motion_icon_query_match_count(query, {"home", "electricity"}) == 2
    assert main._motion_icon_query_match_count(query, {"house", "lightning", "bolt"}) == 2
    assert main._motion_icon_query_match_count(query, {"house"}) == 1

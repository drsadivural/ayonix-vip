"""
A face that comes back continues its track.

Asked for: "Even face is lost and came back, continue from the same tracker
(internally apply a person tracker and if person is lost and came back,
understand it is same person. For this, consider person wearing, accessories
etc)."

A camera's face track ended two seconds after the face was last seen, and the
face that came back was a new track: reported, recognised and named again. It
now takes the ended track's id again when it is where that face was lost a
moment ago, or when the person looks like the one of an ended track by what
they wear (only a lead: the name waits for the server).
"""
from __future__ import annotations

import numpy as np

from gateway.service.edge import vision
from gateway.service.edge.manager import EdgeManager
from gateway.service.edge.tracking import FaceDet, FaceTracker, look_similarity, blend_looks


def face(x: float, y: float = 100.0, size: float = 80.0, score: float = 0.9) -> FaceDet:
    eye = size * 0.5
    left, right = (x + size * 0.25, y + size * 0.4), (x + size * 0.25 + eye, y + size * 0.4)
    nose = ((left[0] + right[0]) / 2, y + size * 0.6)
    return FaceDet(box=(x, y, size, size), landmarks=[left, right, nose, (x + 20, y + 60), (x + 60, y + 60)], score=score)


def bins(*hot: int) -> list:
    h = [0.0] * 16
    for i in hot:
        h[i] += 1.0 / len(hot)
    return h


RED_SHIRT = {"head": bins(13), "torso": bins(0)}
GREEN_SHIRT = {"head": bins(13), "torso": bins(4)}
BLUE_SHIRT = {"head": bins(13), "torso": bins(8)}


def run(t: FaceTracker, frames, looks=None, relinked=None):
    """Feed (time, [faces]) frames; returns the track ids seen per frame."""
    ids = []
    for at, dets in frames:
        t.update(dets, at, capture=lambda d: {"jpeg": b"x"}, quality=lambda d: 0.7,
                 look=(lambda d: looks(d)) if looks else None, relinked=relinked)
        ids.append([tr.id for tr in t.tracks if tr.last_seen == at])
    return ids


def test_looks_are_compared_region_by_region():
    assert look_similarity(RED_SHIRT, RED_SHIRT) == 1.0
    assert look_similarity(RED_SHIRT, GREEN_SHIRT) < 0.3
    assert look_similarity(RED_SHIRT, None) is None
    assert look_similarity({"head": bins(13)}, RED_SHIRT) is None   # no clothes, nothing to go by
    mixed = blend_looks(RED_SHIRT, GREEN_SHIRT, 0.3)
    assert look_similarity(mixed, RED_SHIRT) > look_similarity(mixed, GREEN_SHIRT)


def test_a_face_back_where_it_was_lost_a_moment_ago_is_the_same_track():
    t = FaceTracker()
    told = []
    first = run(t, [(0.0, [face(100)]), (0.2, [face(102)]), (0.4, [face(104)])], relinked=lambda i, how: told.append((i, how)))
    tid = first[-1][0]
    # Gone for 3 s (turned away, behind someone): the track ends after 2 s.
    run(t, [(1.0 + k * 0.2, []) for k in range(14)])
    assert not t.tracks
    back = run(t, [(3.4, [face(110)]), (3.6, [face(112)])], relinked=lambda i, how: told.append((i, how)))
    assert back[-1] == [tid]
    assert told == [(tid, "near")]


def test_someone_back_after_a_while_is_known_by_what_they_wear():
    t = FaceTracker()
    told = []
    looks = lambda d: RED_SHIRT if d.box[0] < 300 or d.box[0] > 500 else GREEN_SHIRT  # noqa: E731
    first = run(t, [(0.0, [face(100)]), (0.2, [face(100)])], looks=looks)
    red = first[-1][0]
    run(t, [(3.0, [])])
    # Someone in green passes; then the red shirt comes back on the other side.
    run(t, [(30.0, [face(400)]), (30.2, [face(400)])], looks=looks, relinked=lambda i, how: told.append((i, how)))
    run(t, [(33.0, [])])
    back = run(t, [(60.0, [face(600)]), (60.2, [face(600)])], looks=looks, relinked=lambda i, how: told.append((i, how)))
    assert back[-1] == [red]
    assert told == [(red, "look")]


def test_someone_in_other_clothes_or_one_of_two_lookalikes_is_new():
    t = FaceTracker()
    run(t, [(0.0, [face(100)]), (0.2, [face(100)])], looks=lambda d: RED_SHIRT)
    run(t, [(3.0, [])])
    told = []
    other = run(t, [(60.0, [face(600)]), (60.2, [face(600)])], looks=lambda d: BLUE_SHIRT,
                relinked=lambda i, how: told.append((i, how)))
    assert told == [] and other[-1]

    t2 = FaceTracker()
    run(t2, [(0.0, [face(100), face(400)]), (0.2, [face(100), face(400)])], looks=lambda d: RED_SHIRT)
    run(t2, [(3.0, [])])
    told2 = []
    run(t2, [(60.0, [face(600)])], looks=lambda d: RED_SHIRT, relinked=lambda i, how: told2.append((i, how)))
    assert told2 == []   # two people in red: no guess


def test_a_lookalike_does_not_take_the_place_of_someone_near_in_other_clothes():
    t = FaceTracker()
    run(t, [(0.0, [face(100)]), (0.2, [face(100)])], looks=lambda d: RED_SHIRT)
    run(t, [(2.5, [])])
    told = []
    run(t, [(2.8, [face(105)])], looks=lambda d: GREEN_SHIRT, relinked=lambda i, how: told.append((i, how)))
    assert told == []   # near, but clearly someone else


def test_the_name_stays_for_a_face_back_near_and_waits_for_one_back_by_its_clothes():
    m = EdgeManager.__new__(EdgeManager)
    m.labels = {7: ("match", "Ana", 0.97, 0.0, "p1"), 8: ("match", "Ben", 0.95, 0.0, "p2")}
    m.relinked(7, "near")
    m.relinked(8, "look")
    assert m.label_for(7) == ("match", "Ana", 0.97)
    assert m.label_for(8) is None


def test_what_a_person_wears_is_read_below_the_face():
    frame = np.full((480, 640, 3), 128, np.uint8)
    frame[60:100, 280:360] = (30, 60, 90)          # hair (BGR)
    frame[100:180, 290:350] = (140, 170, 220)      # face
    frame[210:400, 200:440] = (30, 30, 200)        # a red shirt (BGR)
    det = FaceDet(box=(290, 100, 60, 80), landmarks=[(305, 130), (335, 130), (320, 150), (308, 165), (332, 165)], score=0.9)
    look = vision.person_look(frame, det)
    assert set(look) == {"head", "torso"}
    assert abs(sum(look["torso"]) - 1.0) < 1e-3
    frame2 = frame.copy()
    frame2[210:400, 200:440] = (40, 160, 40)       # the same person in green
    other = vision.person_look(frame2, det)
    assert look_similarity(look, look) > 0.99
    assert look_similarity(look, other) < 0.6
    # A face at the bottom of the picture: no clothes in sight, no looks.
    low = FaceDet(box=(290, 420, 60, 60), landmarks=det.landmarks, score=0.9)
    assert vision.person_look(frame, low) is None

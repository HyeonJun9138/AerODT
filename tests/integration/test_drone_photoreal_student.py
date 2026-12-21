"""The fast student of the photographic repainting (intelligence/training/drone_urban/photoreal_student.py): what it is given and how
it starts. Training itself is not run here.

These need PyTorch: run them with the training environment's Python (data/workspace/environment/urban_training).
Elsewhere they are skipped.
"""
import numpy as np
import pytest

torch = pytest.importorskip("torch")
from PIL import Image  # noqa: E402

from intelligence.training.drone_urban.photoreal_student import (  # noqa: E402
    CLASS_ORDER, Critic, Pairs, Pixels, RealPairs, Student, class_planes, finest, inputs, read_classes, simulated,
    smeared, softened, takes_classes)


def test_the_class_map_becomes_one_plane_a_class():
    labels = np.array([[0, 7], [15, 3]], np.uint8)
    planes = class_planes(labels)
    assert planes.shape == (len(CLASS_ORDER), 2, 2)
    assert planes[CLASS_ORDER.index(7), 0, 1] == 1 and planes[CLASS_ORDER.index(15), 1, 0] == 1
    assert planes[:, 1, 1].sum() == 0, "a class the scene does not name has no plane"
    assert planes.sum() == 3


def test_the_input_is_the_picture_in_minus_one_to_one_and_the_planes(tmp_path):
    picture = Image.new("RGB", (16, 8), (255, 0, 128))
    x = inputs(picture, np.zeros((8, 16), np.uint8))
    assert x.shape == (3 + len(CLASS_ORDER), 8, 16)
    assert x[0].max() == 1 and x[1].min() == -1 and abs(x[2].mean() - (128 / 127.5 - 1)) < 1e-6
    assert x[3].all(), "every pixel is sky in an all-zero map"
    red = np.zeros((8, 16, 3), np.uint8)
    red[:, :, 0] = 16 * 7
    Image.fromarray(red).save(tmp_path / "classes.png")
    assert (read_classes(tmp_path / "classes.png") == 7).all()


def test_the_student_starts_as_the_3d_picture_and_keeps_its_size():
    torch.manual_seed(0)
    student = Student()
    x = torch.rand(1, 3 + len(CLASS_ORDER), 64, 112) * 2 - 1
    y = student(x)
    assert y.shape == (1, 3, 64, 112)
    assert torch.allclose(y, torch.tanh(x[:, :3])), "its last layer starts at zero: at first it returns its input"
    assert Critic()(x, y).shape[:2] == (1, 1)


def test_pairs_are_found_and_cut_into_crops(tmp_path):
    frames = tmp_path / "train_00_x" / "frames"
    frames.mkdir(parents=True)
    for stem in ("000008", "000016"):
        Image.new("RGB", (896, 512), (10, 20, 30)).save(frames / f"{stem}_chase896.jpg")
        Image.new("RGB", (896, 512), (16 * 6, 0, 0)).save(frames / f"{stem}_class896.png")
    Image.new("RGB", (896, 512), (200, 100, 50)).save(frames / "000008_photo896.jpg")
    pairs = Pairs(tmp_path, ["train_*"], crop=(448, 256))
    assert len(pairs) == 1, "an exposure without its repainted picture is not a pair"
    x, y = pairs[0]
    assert x.shape == (3 + len(CLASS_ORDER), 256, 448) and y.shape == (3, 256, 448)
    assert x[3 + CLASS_ORDER.index(6)].all(), "the ground plane is set everywhere"
    with pytest.raises(ValueError):
        Pairs(tmp_path, ["test_*"])


def test_a_student_of_the_picture_alone_needs_no_class_map(tmp_path):
    # 2026-12-12: a live view has the 3D picture it draws; a class map would be a second drawing of every frame.
    picture = Image.new("RGB", (16, 8), (255, 0, 128))
    assert inputs(picture, None).shape == (3, 8, 16)
    student, classes = Student(3), Student()
    assert not takes_classes(student) and takes_classes(classes)
    x = torch.rand(1, 3, 64, 112) * 2 - 1
    assert torch.allclose(student(x), torch.tanh(x)) and Critic(6)(x, student(x)).shape[:2] == (1, 1)
    frames = tmp_path / "train_00_x" / "frames"
    frames.mkdir(parents=True)
    Image.new("RGB", (896, 512), (10, 20, 30)).save(frames / "000008_chase896.jpg")
    Image.new("RGB", (896, 512), (200, 100, 50)).save(frames / "000008_photo896.jpg")
    with pytest.raises(ValueError):
        Pairs(tmp_path, ["train_*"])
    x, y = Pairs(tmp_path, ["train_*"], classes=False)[0]
    assert x.shape == (3, 256, 448) and y.shape == (3, 256, 448)


def test_the_live_view_s_graph_takes_and_gives_the_picture_s_bytes():
    # 2026-12-12: the scaling to -1..1 and back is done in the exported graph (on the GPU under DirectML), not by the
    # live view's worker.
    torch.manual_seed(0)
    student = Student(3).eval()
    picture = torch.randint(0, 256, (1, 32, 48, 3), dtype=torch.uint8)
    with torch.no_grad():
        photo = Pixels(student, torch.float32)(picture)
        x = picture.permute(0, 3, 1, 2).float() / 127.5 - 1
        expected = ((student(x) + 1) * 127.5 + .5).clamp(0, 255).floor().permute(0, 2, 3, 1)
    assert photo.dtype == torch.uint8 and photo.shape == (1, 32, 48, 3)
    assert (photo.float() - expected).abs().max() <= 1


def test_a_real_photograph_is_made_to_look_as_the_3d_scene_draws_a_place():
    # 2026-12-12 evening: the student learns real detail from real photographs given back from plain versions of them.
    rng = np.random.default_rng(0)
    yy, xx = np.mgrid[0:256, 0:448]
    windows = ((yy // 6) % 2 == 0) & ((xx // 5) % 2 == 0)
    photo = np.where(windows[:, :, None], [40, 60, 90], [200, 190, 170]).astype(np.uint8)
    photo[:, 224:] = [70, 120, 60]
    plain = simulated(photo, rng)
    assert plain.dtype == np.uint8 and plain.shape == photo.shape
    detail = lambda a: np.abs(np.diff(a.astype(np.float32), axis=1)).mean()
    kept = [detail(simulated(photo, np.random.default_rng(seed))[:, 20:200]) / detail(photo[:, 20:200]) for seed in range(8)]
    assert max(kept) < .9 and np.mean(kept) < .75, f"the windows mostly smoothed away: {np.round(kept, 2)}"
    assert abs(plain[:, 300:].astype(np.float32).mean() - photo[:, 300:].astype(np.float32).mean()) < 30, "the grass stays grass"


def test_the_teacher_s_buildings_can_be_softened_without_blurring_their_outlines(tmp_path):
    # 2026-12-13: the city teacher gives buildings upright fins, each time elsewhere; --soften-buildings blurs them out
    # of the picture the student learns towards, from building pixels alone, so the buildings' outlines stay sharp.
    xx = np.mgrid[0:64, 0:96][1]
    building = np.zeros((64, 96), bool)
    building[:, 40:] = True
    picture = np.where(building[..., None], np.where(((xx // 2) % 2 == 0)[..., None], 200., 60.), 30.).astype(np.float32)
    picture = np.repeat(picture[..., :1], 3, 2)
    soft = softened(picture, building, 2.)
    assert np.array_equal(soft[:, :40], picture[:, :40]), "outside the buildings nothing changes"
    assert soft[:, 50:86].std() < .1 * picture[:, 50:86].std(), "the fins are gone"
    assert abs(soft[:, 41:44].mean() - 130) < 15, "the outline does not take the ground's colour"
    run = tmp_path / "train_00_orbit" / "frames"
    run.mkdir(parents=True)
    xx = np.mgrid[0:256, 0:448][1]
    fins = np.where(xx >= 187, np.where((xx // 2) % 2 == 0, 200, 60), 30).astype(np.uint8)
    Image.fromarray(np.repeat(fins[..., None], 3, 2)).save(run / "000004_chase896.jpg", quality=98)
    Image.fromarray(np.repeat(fins[..., None], 3, 2)).save(run / "000004_city896.jpg", quality=98)
    labels = np.zeros((256, 448, 3), np.uint8)
    labels[:, 187:, 0] = 5 * 16
    Image.fromarray(labels).save(run / "000004_class896.png")
    pairs = Pairs(tmp_path, ["train_*"], crop=(448, 256), flips=False, classes=False, photo="city896", soften=2.)
    x, y = pairs[0]
    assert x.shape == (3, 256, 448) and float(y[:, :, 250:400].std()) < .1 * float(x[:, :, 250:400].std())


def test_the_buildings_can_come_from_another_repainting(tmp_path):
    # 2026-12-13: the campus look keeps a building's own windows the same from every side; the city look paints new
    # fins at every view. --buildings-from photo896 takes the buildings from the campus look where a view has it.
    run = tmp_path / "train_00_orbit" / "frames"
    run.mkdir(parents=True)
    for stem in ("000004", "000008"):
        Image.new("RGB", (448, 256), (90, 90, 90)).save(run / f"{stem}_chase896.jpg")
        Image.new("RGB", (448, 256), (20, 200, 20)).save(run / f"{stem}_city896.jpg", quality=98)
        labels = np.zeros((256, 448, 3), np.uint8)
        labels[:, 224:, 0] = 5 * 16
        Image.fromarray(labels).save(run / f"{stem}_class896.png")
    Image.new("RGB", (448, 256), (200, 30, 30)).save(run / "000004_photo896.jpg", quality=98)
    pairs = Pairs(tmp_path, ["train_*"], crop=(448, 256), flips=False, classes=False, photo="city896",
                  buildings="photo896")
    to_rgb = lambda t: (t.numpy().transpose(1, 2, 0) + 1) * 127.5
    mixed, alone = to_rgb(pairs[0][1]), to_rgb(pairs[1][1])
    assert abs(mixed[128, 300, 0] - 200) < 8 and abs(mixed[128, 300, 1] - 30) < 8, "the building from the campus look"
    assert abs(mixed[128, 100, 1] - 200) < 8, "the rest from the city look"
    assert abs(alone[128, 300, 1] - 200) < 8, "a view the campus look did not paint keeps the city look"


def test_the_finest_texture_is_measured_cell_by_cell():
    # 2026-12-13: --calm holds the student's finest texture (periods of 3 to 7 pixels) to the target's, cell by cell.
    yy, xx = torch.meshgrid(torch.arange(64.), torch.arange(96.), indexing="ij")
    flat = torch.zeros(1, 3, 64, 96)
    scratched = ((xx // 2) % 2 * 2 - 1).expand(1, 3, 64, 96) * .5
    broad = torch.sin(xx * 2 * torch.pi / 32).expand(1, 3, 64, 96) * .5
    assert finest(flat).shape == (1, 1, 4, 6)
    assert float(finest(flat).max()) < 1e-3
    assert float(finest(scratched).mean()) > 10 * float(finest(broad).mean()), "fine scratches, not broad bands"


def test_the_scene_s_streaks_can_be_drawn_on_real_photographs_too(tmp_path):
    # 2026-12-13: the round-1 student sharpened the streaks of the 3D scene's walls into scratches. Given back from
    # streaked versions of themselves (look "sim"), real photographs teach it to paint over streaks instead.
    yy = np.mgrid[0:256, 0:448][0]
    floors = np.where(((yy // 6) % 2 == 0)[:, :, None], [40, 60, 90], [200, 190, 170]).astype(np.uint8)
    streaked = smeared(floors.astype(np.float32) / 255, np.random.default_rng(3))
    assert streaked.shape == floors.shape and 0 <= streaked.min() and streaked.max() <= 1
    across = lambda a: np.abs(np.diff(a.astype(np.float32), axis=0)).mean()
    mild = np.mean([across(simulated(floors, np.random.default_rng(seed))) for seed in range(8)])
    sim = np.mean([across(simulated(floors, np.random.default_rng(seed), "sim")) for seed in range(8)])
    assert sim < mild, f"streaks and a smaller picture take more of the detail away: {sim:.1f} against {mild:.1f}"
    picture = simulated(floors, np.random.default_rng(0), "sim")
    assert abs(picture.astype(np.float32).mean() - floors.astype(np.float32).mean()) < 30, "the colours stay"
    (tmp_path / "facade_inner").mkdir()
    Image.new("RGB", (380, 512), (90, 120, 150)).save(tmp_path / "facade_inner" / "00000.jpg")
    real = RealPairs(tmp_path, crop=(448, 256), sets=("facade_inner",), look="sim")
    x, y = real[0]
    assert real.look == "sim" and x.shape == y.shape == (3, 256, 448), "a set is any folder the shares name"


def test_real_photographs_are_found_by_set_cut_into_crops_and_drawn_by_share(tmp_path):
    for name, count, size in (("uavid", 2, (1344, 756)), ("facade", 3, (380, 512))):
        (tmp_path / name).mkdir()
        for index in range(count):
            Image.new("RGB", size, (90, 120, 150)).save(tmp_path / name / f"{index:05d}.jpg")
    real = RealPairs(tmp_path, crop=(448, 256), sets=("uavid", "facade", "visdrone"))
    assert len(real) == 5
    x, y = real[4]
    assert x.shape == (3, 256, 448) and y.shape == (3, 256, 448), "a facade smaller than the crop is scaled up to it"
    assert float(y.min()) >= -1 and float(y.max()) <= 1
    weights = real.weights({"uavid": .5, "facade": .5})
    assert abs(sum(weights[:2]) - .5) < 1e-9 and abs(sum(weights[2:]) - .5) < 1e-9, "each set by its share, whatever its size"
    with pytest.raises(ValueError):
        RealPairs(tmp_path / "none")


def test_the_judges_see_a_pair_or_a_picture_alone_and_say_what_their_layers_saw():
    x, y = torch.rand(2, 3, 64, 96) * 2 - 1, torch.rand(2, 3, 64, 96) * 2 - 1
    score, seen = Critic(6).features(x, y)
    assert torch.allclose(score, Critic.forward(Critic(6), x, y) * 0 + score) and len(seen) == 4
    alone = Critic(3)
    assert alone(y).shape[:2] == (2, 1) and len(alone.features(y)[1]) == 4


def test_pairs_learn_from_the_repainting_they_are_told(tmp_path):
    frames = tmp_path / "train_00_x_orbit" / "frames"
    frames.mkdir(parents=True)
    Image.new("RGB", (896, 512), (10, 20, 30)).save(frames / "000008_chase896.jpg")
    Image.new("RGB", (896, 512), (200, 100, 50)).save(frames / "000008_photo896.jpg")
    Image.new("RGB", (896, 512), (90, 90, 90)).save(frames / "000012_chase896.jpg")
    Image.new("RGB", (896, 512), (60, 70, 80)).save(frames / "000012_city896.jpg")
    city = Pairs(tmp_path, ["train_*"], classes=False, photo="city896")
    assert [item[2].name for item in city.items] == ["000012_city896.jpg"]
    assert len(Pairs(tmp_path, ["train_*"], classes=False)) == 1
    # Every pattern finds its pairs, and a pattern given twice weighs its runs twice (2026-12-12: the second pattern
    # found none while the loop's name hid the repainting's).
    top = tmp_path / "train_00_x_top" / "frames"
    top.mkdir(parents=True)
    Image.new("RGB", (896, 512), (90, 90, 90)).save(top / "000030_chase896.jpg")
    Image.new("RGB", (896, 512), (60, 70, 80)).save(top / "000030_city896.jpg")
    weighted = Pairs(tmp_path, ["train_*_orbit", "train_*_orbit", "train_*_top"], classes=False, photo="city896")
    assert [item[2].parent.parent.name for item in weighted.items] == ["train_00_x_orbit", "train_00_x_orbit", "train_00_x_top"]


"""Photographs of the 3D scene: a diffusion model repaints each picture as a photograph, every outline kept in place.

What is where stays what the 3D scene drew: positions, sizes and headings of the road users and the campus around
them. The diffusion model only changes how they look. Each picture is repainted from a part-noised copy of itself
(image to image), a ControlNet holds the repainting to the picture's own outlines (Canny edges), the road users and
water are held to the 3D picture for most of the steps by the scene's own class map, and every picture of a film
starts from the same noise. Each picture is still painted on its own, so a film flickers (see the decision record
20261212_drone_generative_and_photoreal_view.md for what was tried against it).

    python -m intelligence.training.drone_urban.photoreal_view <run folder> <output> --stills 300 600 --film 300 450

Models, as published and kept under data/workspace/models/drone_urban/pretrained/huggingface:
stabilityai/stable-diffusion-xl-base-1.0 (fp16), madebyollin/sdxl-vae-fp16-fix, diffusers/controlnet-canny-sdxl-1.0.
"""
import argparse
import json
from pathlib import Path
import time

import cv2
import imageio
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import torch

ROOT = Path(__file__).resolve().parents[3]
PRETRAINED = ROOT / "data/workspace/models/drone_urban/pretrained/huggingface"
BASE, AUTOENCODER, CONTROL = ("stabilityai/stable-diffusion-xl-base-1.0", "madebyollin/sdxl-vae-fp16-fix",
                              "diffusers/controlnet-canny-sdxl-1.0")
SIZE = (1344, 768)  # an SDXL training size near 16:9
FONT = "C:/Windows/Fonts/malgunbd.ttf"
# The text encoders read 77 tokens at most: each prompt with its light stays under that (tools/prompt_tokens.py).
SCENE = ("drone photo from behind and above, campus road by a lake in Seoul, asphalt with lane markings, crosswalk, "
         "sidewalks, cars, buses, pedestrians, cyclists, lawn, trees, campus buildings")
LIGHT = {"day": "sunny day, crisp shadows",
         "overcast": "overcast, soft daylight",
         "dusk": "dusk, warm low sunlight, street lights"}
STYLE = "photorealistic, real photo, sharp, high detail"
NEGATIVE = ("3d render, cgi, computer graphics, video game, simulation, cartoon, anime, illustration, painting, "
            "toy, miniature, plastic, low poly, blurry, lowres, jpeg artifacts, deformed, distorted, disfigured, "
            "extra limbs, duplicate, text, watermark, logo, frame, border")
# The `city` look (2026-12-12 evening, the user: the photograph should not copy the simulation but look better than
# it, buildings as real buildings with their windows, materials and colours, and not only of this campus): any city
# street as a drone photographs it, the outlines held only where the scene's classes meet and where the 3D picture has
# strong lines inside a building (its blurred facade textures are not traced), more of the picture repainted, and an
# architectural rendering's look kept off (data/workspace/logs/runs/20261212-weekend/real/probe-2).
CITY_SCENE = ("real aerial photograph taken by a drone over a city street, office buildings with facades and many "
              "windows, asphalt road, lane markings, parked and moving cars, buses, pedestrians, trees, grass, natural colors")
CITY_TOP_SCENE = "real top-down drone photograph of a city block, building roofs, roads, cars, trees, grass, natural colors"
NOT_RENDERED = ", architectural rendering, render, unreal engine, sketchup, clean cgi, oversaturated"
# --summer (2026-12-13): the city look painted the lakeside bushes yellow and orange now and then, and the students
# learned orange blobs from that (data/workspace/logs/runs/20261212-weekend/real/probe-4).
SUMMER = ("trees, grass, natural colors", "green trees and shrubs, green lawns, summer, natural colors")
NOT_AUTUMN = ", autumn leaves, yellow foliage, orange trees, dry grass, flower beds"


# What the 3D scene says each pixel shows (generative_view_page.js, classMap): sixteen times the class in red.
CLASSES = {0: "sky", 2: "parked car", 4: "trees", 5: "building", 6: "ground", 7: "water", 8: "street lamp",
           15: "road user"}
ROAD_USER, WATER = 15, 7


def fit(picture, size=SIZE, resample=Image.LANCZOS):
    """The picture scaled to cover `size` and cut evenly to it."""
    w, h = size
    scale = max(w / picture.width, h / picture.height)
    picture = picture.resize((round(picture.width * scale), round(picture.height * scale)), resample)
    left, top = (picture.width - w) // 2, (picture.height - h) // 2
    return picture.crop((left, top, left + w, top + h))


def scene_classes(path, size=SIZE):
    """The class of every pixel from the 3D scene's class map, fitted to `size` like the picture."""
    labels = np.round(np.asarray(Image.open(path).convert("RGB"))[:, :, 0] / 16).astype(np.uint8)
    return np.asarray(fit(Image.fromarray(labels), size, Image.NEAREST))


def grown(mask, pixels):
    return cv2.dilate(mask.astype(np.uint8), np.ones((2 * pixels + 1, 2 * pixels + 1), np.uint8)) > 0


# How long each class is held to the 3D picture, as a share of the steps: road users and water to the late steps, so
# only their surface is repainted. Holding the ground, buildings and trees as well steadies a film but keeps their 3D
# look (2026-12-12: ground 0.35, buildings 0.15, trees 0.2 took the flicker from 4.4 to 3.0 times the 3D film's and
# much of the realism with it).
HOLD = {ROAD_USER: .7, WATER: .7}


def hold_shares(labels, plan):
    """The share of the steps every pixel is held for, by its class."""
    shares = np.zeros(labels.shape, np.float32)
    for label, share in plan.items():
        shares[labels == label] = share
    return shares


def parse_plan(text):
    return {int(label): float(share) for label, share in (item.split(":") for item in text.split(",") if item)}


def outlines(picture, low=60, high=150):
    """Canny edges of a picture, white on black in three channels, as the ControlNet was trained on."""
    gray = cv2.GaussianBlur(cv2.cvtColor(np.asarray(picture), cv2.COLOR_RGB2GRAY), (3, 3), 0)
    edges = cv2.Canny(gray, low, high, L2gradient=True)
    return Image.fromarray(np.repeat(edges[:, :, None], 3, 2))


BUILDING = 5


def class_outlines(picture, labels, low=60, high=150, strong=(140, 260)):
    """The outlines a building is held to without its texture: the picture's own edges outside buildings, inside them
    only its strong lines (the building's own corners and storeys, not its blurred facade photograph), and everywhere
    the outlines between the scene's classes."""
    gray = cv2.GaussianBlur(cv2.cvtColor(np.asarray(picture), cv2.COLOR_RGB2GRAY), (3, 3), 0)
    weak = cv2.Canny(gray, low, high, L2gradient=True) > 0
    firm = cv2.Canny(gray, *strong, L2gradient=True) > 0
    bounds = cv2.morphologyEx(labels, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)) > 0
    edges = np.where(grown(labels == BUILDING, 1), firm, weak) | bounds
    return Image.fromarray(np.repeat((edges * 255).astype(np.uint8)[:, :, None], 3, 2))


def road_users(picture, empty, limit=25, grow=6):
    """Where the 3D scene shows road users and their shadows: it differs from the same view with nobody on the road."""
    differs = np.abs(np.asarray(picture, np.int16) - np.asarray(empty, np.int16)).max(2) > limit
    differs = cv2.morphologyEx(differs.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    return cv2.dilate(differs, np.ones((2 * grow + 1, 2 * grow + 1), np.uint8)) > 0, differs > 0


def agreement(a, b, where=None, reach=2):
    """Of the edges of `a`, the share with an edge of `b` within `reach` pixels (and the other way round)."""
    a, b = np.asarray(a)[:, :, 0] > 0, np.asarray(b)[:, :, 0] > 0
    kernel = np.ones((2 * reach + 1, 2 * reach + 1), np.uint8)
    near_a, near_b = cv2.dilate(a.astype(np.uint8), kernel) > 0, cv2.dilate(b.astype(np.uint8), kernel) > 0
    if where is not None:
        a, b = a & where, b & where
    return float((a & near_b).sum() / max(1, a.sum())), float((b & near_a).sum() / max(1, b.sum()))


class Painter:
    def __init__(self, device="cuda"):
        from diffusers import (AutoencoderKL, ControlNetModel, DPMSolverMultistepScheduler,
                               StableDiffusionXLControlNetImg2ImgPipeline)
        kind = torch.float16 if device.startswith("cuda") else torch.float32
        autoencoder = AutoencoderKL.from_pretrained(AUTOENCODER, torch_dtype=kind, cache_dir=PRETRAINED)
        control = ControlNetModel.from_pretrained(CONTROL, torch_dtype=kind, variant="fp16", cache_dir=PRETRAINED)
        self.pipe = StableDiffusionXLControlNetImg2ImgPipeline.from_pretrained(
            BASE, vae=autoencoder, controlnet=control, torch_dtype=kind, variant="fp16", use_safetensors=True,
            cache_dir=PRETRAINED)
        self.pipe.scheduler = DPMSolverMultistepScheduler.from_config(self.pipe.scheduler.config, use_karras_sigmas=True)
        self.pipe.to(device)
        self.pipe.set_progress_bar_config(disable=True)
        self.device, self.prompts = device, {}

    def prompt(self, lighting, scene=SCENE):
        if (scene, lighting) not in self.prompts:
            text = f"{scene}, {LIGHT[lighting]}, {STYLE}"
            embeds = self.pipe.encode_prompt(text, device=self.device, do_classifier_free_guidance=True,
                                             negative_prompt=NEGATIVE)
            self.prompts[scene, lighting] = dict(zip(("prompt_embeds", "negative_prompt_embeds", "pooled_prompt_embeds",
                                                      "negative_pooled_prompt_embeds"), embeds))
        return self.prompts[scene, lighting]

    @torch.no_grad()
    def paint(self, picture, edges, lighting, strength, control, guidance, steps, seed, control_end=1., anchors=(),
              scene=SCENE):
        """The picture repainted, with parts of it held while they are.

        `anchors` are (picture, shares) pairs at the picture's size: the shares say for how much of the steps each
        pixel is held to that picture (hold_shares). While a pixel is held its part of the latents is put back after
        every step to the anchor's own latents at the noise of the next step, so the repainting there only finishes
        the surface of what is already in place (as inpainting does, inside out). Later anchors win where they
        overlap. The latents are an eighth of the picture's size: a latent cell is held by the share of its 8 by 8
        pixels that are, made firm above three quarters and free below a quarter, which keeps the ground round a road
        user from being held with it.
        """
        callback = None
        pipe = self.pipe
        anchors = [(anchor, shares) for anchor, shares in anchors if shares is not None and shares.any()]
        if anchors:
            taken = max(1, int(steps * strength))
            prepared, noise = [], None
            for anchor, shares in anchors:
                image = pipe.image_processor.preprocess(anchor).to(self.device, pipe.vae.dtype)
                start = pipe.vae.encode(image).latent_dist.mean * pipe.vae.config.scaling_factor
                if noise is None:
                    noise = torch.randn(start.shape, generator=torch.Generator(self.device).manual_seed(seed + 1),
                                        device=self.device, dtype=start.dtype)
                cells = (start.shape[3], start.shape[2])
                masks = []
                for index in range(taken):
                    covered = cv2.resize((shares > (index + 1) / taken).astype(np.float32), cells,
                                         interpolation=cv2.INTER_AREA)
                    masks.append(torch.from_numpy(np.clip((covered - .25) / .5, 0, 1)).to(self.device, start.dtype)[None, None])
                prepared.append((start, masks))

            def callback(pipe, index, timestep, values):
                latents = values["latents"]
                if index + 1 < taken:
                    for start, masks in prepared:
                        if masks[index].any():
                            # After a step the scheduler's own index names the next noise level (add_noise uses it).
                            target = pipe.scheduler.add_noise(start, noise, timestep.reshape(1))
                            latents = masks[index] * target + (1 - masks[index]) * latents
                return {"latents": latents}
        out = pipe(image=picture, control_image=edges, strength=strength, controlnet_conditioning_scale=control,
                   control_guidance_end=control_end, guidance_scale=guidance, num_inference_steps=steps,
                   generator=torch.Generator(self.device).manual_seed(seed), output_type="pil",
                   callback_on_step_end=callback, callback_on_step_end_tensor_inputs=["latents"],
                   **self.prompt(lighting, scene)).images[0]
        return out


def frame_path(run, frame, kind):
    return run / "frames" / f"{frame:06d}_{kind}.jpg"


def saved_path(run, frame, name="photo896"):
    """Where --save keeps a repainted exposure: beside its 3D picture, at the 3D picture's size."""
    return run / "frames" / f"{frame:06d}_{name}.jpg"


def title_bar(width, texts, height=44):
    bar = Image.new("RGB", (width, height), (245, 247, 250))
    pen, font = ImageDraw.Draw(bar), ImageFont.truetype(FONT, 24)
    for left, span, text in texts:
        pen.text((left + span / 2, height / 2), text, font=font, fill=(20, 28, 40), anchor="mm")
    return bar


def side_by_side(left, right, titles):
    width, height = left.width, left.height
    sheet = Image.new("RGB", (2 * width, height + 44))
    sheet.paste(title_bar(2 * width, [(0, width, titles[0]), (width, width, titles[1])]), (0, 0))
    sheet.paste(left, (0, 44))
    sheet.paste(right, (width, 44))
    return sheet


def main(args):
    run, output = Path(args.run), Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    definition = json.loads((run / "run.json").read_bytes())
    lighting = args.lighting or definition["lighting"]
    # A run seen from elsewhere than behind and above the flight says what it shows (generative_view_capture.py
    # record_views: the top view).
    scene = definition.get("scene", SCENE)
    global NEGATIVE
    if args.look == "city":
        scene = CITY_TOP_SCENE if "scene" in definition else CITY_SCENE
        NEGATIVE += NOT_RENDERED
        if args.summer:
            scene = scene.replace(*SUMMER)
            NEGATIVE += NOT_AUTUMN
    kind = args.kind if frame_path(run, 1, args.kind).exists() else "chase"
    empty_kind = kind.replace("chase", "empty")
    painter = Painter()
    settings = dict(run=run.name, kind=kind, look=args.look, lighting=lighting, strength=args.strength, control=args.control,
                    control_end=args.control_end, guidance=args.guidance, steps=args.steps, seed=args.seed,
                    edges=[args.low, args.high], size=list(SIZE), models=[BASE, AUTOENCODER, CONTROL])
    if args.look == "city":
        settings["firm"] = list(args.firm)
        settings["summer"] = args.summer
    titles = ("3D 화면", "실사화 화면")
    # The film's pictures in order, then the stills outside it.
    film = list(range(args.film[0], args.film[1])) if args.film else []
    frames = film + [frame for frame in args.stills or [] if frame not in film]
    if args.every:
        # Pairs for training a fast student (photoreal_student.py): every n-th exposure, kept beside its 3D picture.
        # A run's `skip` names pictures with nothing to learn from (a map view from inside a building, views_filter.py).
        count, skip = definition["frames"], set(definition.get("skip", ()))
        frames += [frame for frame in range(args.every + args.offset, count + 1, args.every)
                   if frame not in frames and frame not in skip and not (args.save and saved_path(run, frame, args.save_as).exists())]
    painted, spent, scores = {}, [], []
    class_kind = kind.replace("chase", "class")
    plan = parse_plan(args.hold_map) if args.hold_map else {}
    if plan:
        settings["hold_map"] = {CLASSES.get(label, label): share for label, share in plan.items()}
    for frame in frames:
        source = fit(Image.open(frame_path(run, frame, kind)).convert("RGB"))
        edges = outlines(source, args.low, args.high)
        empty = frame_path(run, frame, empty_kind)
        classes = run / "frames" / f"{frame:06d}_{class_kind}.png"
        near = users = labels = None
        if classes.exists():
            # The scene's own classes: the road users exactly.
            labels = scene_classes(classes)
            users = labels == ROAD_USER
            near = grown(users, 6)
        elif empty.exists():
            near, users = road_users(source, fit(Image.open(empty).convert("RGB")))
        if (plan or args.look == "city") and labels is None:
            raise FileNotFoundError(f"Holding to the 3D picture needs the scene's class map: {classes}")
        if args.look == "city":
            edges = class_outlines(source, labels, args.low, args.high, tuple(args.firm))
        anchors = [(source, hold_shares(labels, plan))] if plan else []
        torch.cuda.synchronize()
        began = time.perf_counter()
        result = painter.paint(source, edges, lighting, args.strength, args.control, args.guidance, args.steps,
                               args.seed, args.control_end, anchors, scene)
        torch.cuda.synchronize()
        spent.append(time.perf_counter() - began)
        if frame in film:
            painted[frame] = result
        if args.save:
            result.resize((896, 512), Image.LANCZOS).save(saved_path(run, frame, args.save_as), quality=94)
        after = outlines(result, args.low, args.high)
        overall = agreement(edges, after)
        row = dict(frame=frame, seconds=spent[-1], edges_kept=overall[0], edges_true=overall[1])
        if users is not None and users.sum() >= 200:
            kept = agreement(edges, after, near)
            row.update(road_user_share=float(users.mean()), road_user_edges_kept=kept[0], road_user_edges_true=kept[1])
        scores.append(row)
        if frame in (args.stills or []):
            side_by_side(source, result, titles).save(output / f"{run.name}_{frame:06d}.png")
            edges.save(output / f"{run.name}_{frame:06d}_edges.png")
        if len(scores) % 25 == 0:
            print(json.dumps(row), flush=True)
    figures = dict(settings, frames=len(scores), seconds_per_frame=float(np.mean(spent[1:] or spent)),
                   edges_kept=float(np.mean([row["edges_kept"] for row in scores])),
                   edges_true=float(np.mean([row["edges_true"] for row in scores])))
    users = [row for row in scores if "road_user_edges_kept" in row]
    if users:
        figures.update(road_user_frames=len(users),
                       road_user_edges_kept=float(np.mean([row["road_user_edges_kept"] for row in users])),
                       road_user_edges_true=float(np.mean([row["road_user_edges_true"] for row in users])))
    if film:
        small = lambda picture: np.asarray(picture.convert("L").resize((SIZE[0] // 4, SIZE[1] // 4), Image.BILINEAR), np.float32)
        before = [small(fit(Image.open(frame_path(run, frame, kind)).convert("RGB"))) for frame in film]
        after = [small(painted[frame]) for frame in film]
        change = lambda pictures: float(np.mean([np.abs(b - a).mean() for a, b in zip(pictures, pictures[1:])]))
        figures.update(film_frames=len(film), change_3d=change(before), change_painted=change(after),
                       flicker=change(after) / max(1e-6, change(before)))
        interval = definition.get("interval_s", .08)
        with imageio.get_writer(output / f"{run.name}_{film[0]:06d}_{film[-1]:06d}.mp4", fps=round(1 / interval, 2),
                                quality=8, macro_block_size=8) as writer:
            for frame in film:
                source = fit(Image.open(frame_path(run, frame, kind)).convert("RGB"), (896, 512))
                writer.append_data(np.asarray(side_by_side(source, painted[frame].resize((896, 512), Image.LANCZOS), titles)))
    name = f"{run.name}_figures" + (f"_{args.name}" if args.name else "")
    (output / f"{name}.json").write_text(json.dumps(dict(figures, rows=scores), indent=1) + "\n", encoding="utf8")
    print(json.dumps(figures), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("run", type=Path, help="A run folder of generative_view_capture.py.")
    parser.add_argument("output", type=Path)
    parser.add_argument("--kind", default="chase896", help="Which recording of the flight scene to repaint.")
    parser.add_argument("--stills", type=int, nargs="*", help="Exposures to save as pictures beside the 3D scene.")
    parser.add_argument("--film", type=int, nargs=2, metavar=("FIRST", "END"), help="Exposures to make a film of.")
    parser.add_argument("--lighting", choices=sorted(LIGHT), help="Default: the run's own.")
    parser.add_argument("--every", type=int, help="Also repaint every n-th exposure of the run (pairs for a student).")
    parser.add_argument("--offset", type=int, default=0, help="With --every: start this many exposures later (more pairs "
                        "between those already made).")
    parser.add_argument("--save", action="store_true", help="Keep each repainted exposure beside its 3D picture.")
    parser.add_argument("--save-as", default="photo896", help="The name a kept exposure is given: <frame>_<name>.jpg.")
    parser.add_argument("--look", choices=("campus", "city"), default="campus",
                        help="campus: this campus as the 3D picture draws it; city: any city street as a drone "
                             "photographs it, its buildings repainted from their outlines (CITY_SCENE).")
    parser.add_argument("--strength", type=float, default=.85, help="How much of each picture is repainted (0 to 1).")
    parser.add_argument("--control", type=float, default=.9, help="How strongly the outlines hold the repainting.")
    parser.add_argument("--control-end", type=float, default=1., help="The share of the steps the outlines hold.")
    parser.add_argument("--guidance", type=float, default=5.5)
    parser.add_argument("--steps", type=int, default=30, help="Scheduler steps; strength times this are taken.")
    parser.add_argument("--low", type=int, default=60, help="Canny's lower threshold.")
    parser.add_argument("--high", type=int, default=150, help="Canny's upper threshold.")
    parser.add_argument("--summer", action="store_true", help="With --look city: summer greens, no autumn colours.")
    parser.add_argument("--firm", type=int, nargs=2, default=[140, 260], metavar=("LOW", "HIGH"),
                        help="With --look city: Canny's thresholds inside buildings (lower keeps their window rows).")
    parser.add_argument("--hold-map", default=",".join(f"{label}:{share}" for label, share in HOLD.items()),
                        help="class:share pairs, how long each class is held to the 3D picture (needs the scene's "
                             "class map). Empty: off.")
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--name", help="A name for the figures of this setting.")
    main(parser.parse_args())

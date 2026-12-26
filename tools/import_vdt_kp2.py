"""Import the two civil VDT model definitions and their referenced numeric data."""

import argparse
import hashlib
import json
from pathlib import Path
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "models/packages/vehicles/air/vdt_kp2/1.0.0"
MODELS = ("kp2a_v04", "kp2c_v21")


def add_rotor_reactions(model):
    """Body forces at the source hub locations. Zero unless AeroDT supplies the increments."""
    reactions = ET.SubElement(model, "external_reactions")
    for index, hub in enumerate(model.findall("propulsion/engine/thruster/location")):
        force = ET.SubElement(reactions, "force", name=f"disk{index}", frame="BODY")
        location = ET.SubElement(force, "location", unit=hub.get("unit"))
        direction = ET.SubElement(force, "direction")
        for axis in "xyz":
            ET.SubElement(location, axis).text = hub.findtext(axis).strip()
            ET.SubElement(direction, axis).text = "-1" if axis == "z" else "0"


def import_models(source, destination):
    sources = {}

    def read(relative):
        data = (source / relative).read_bytes()
        sources[relative] = hashlib.sha256(data).hexdigest()
        return ET.fromstring(data)

    def write(relative, root):
        path = destination / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("wb") as file:  # by name it would write the line ends of Windows, which the package does not have
            ET.ElementTree(root).write(file, encoding="utf-8", xml_declaration=True)

    for name in MODELS:
        aircraft = f"aircraft/{name}/{name}.xml"
        model = read(aircraft)
        model.set("version", "2.0")  # JSBSim XML schema used by the packaged host.
        for child in list(model):
            if child.tag in ("input", "output"):
                model.remove(child)
        for system in model.findall("system"):
            filename = system.get("file")
            path = next(p for p in (source / "systems").iterdir() if p.name.lower() == filename.lower())
            relative = f"systems/{path.name}"
            write(f"systems/{filename}", read(relative))
        for engine in model.findall("propulsion/engine"):
            motor_path = f"engine/{engine.get('file')}.xml"
            motor = read(motor_path)
            # Upstream FGElectric takes shaft watts as a fraction of this scale.
            # The Python drive computes actual available power at each tick.
            scale = float(
                motor.findtext("power_peak")
                or float(engine.findtext("esc/VoltageMax")) * float(motor.findtext("current_peak"))
            )
            ET.SubElement(motor, "power", unit="WATTS").text = str(scale)
            write(motor_path, motor)
            prop_path = f"engine/{engine.find('thruster').get('file')}.xml"
            write(prop_path, read(prop_path))
        battery = f"engine/{model.find('propulsion/battery').get('file')}.xml"
        write(battery, read(battery))
        if name == "kp2a_v04":
            # A zero shift evaluates the original file. The flight-test setting is
            # explicitly selected by the runtime and reported in the instruments.
            pitch_sum = model.find("aerodynamics/axis[@name='PITCH']/function/product/sum")
            translation = ET.SubElement(pitch_sum, "product")
            ET.SubElement(translation, "property").text = "-vdt/reference-shift-chords"
            ET.SubElement(translation, "property").text = "aero/coefficient/CL"
        add_rotor_reactions(model)
        write(aircraft, model)
    (destination / "sources.json").write_text(
        json.dumps({"source": "KADA VDT/kfds/kfds_xml", "sha256": dict(sorted(sources.items()))}, indent=2)
        + "\n",
        encoding="utf-8", newline="\n",
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kfds_xml", type=Path)
    parser.add_argument("--destination", type=Path, default=PACKAGE)
    args = parser.parse_args()
    import_models(args.kfds_xml, args.destination)

import * as T from 'three';

const models = ['sedan', 'hatchback', 'suv'];
const finish = {
  white: 0xe1e2dc, silver: 0xa8afb3, graphite: 0x353b3f, blue: 0x405565, red: 0x902f2c,
};
const representative = ['sedan', 'hatchback', 'sedan', 'suv', 'hatchback', 'suv', 'sedan'];

export async function loadParkedCars(loader, directory) {
  const entries = await Promise.all(models.flatMap(model => ['near','far'].map(async level => {
    const {scene} = await loader.loadAsync(directory + 'parked_' + model + '_' + level + '.glb');
    return [model + '_' + level, scene];
  })));
  return new Map(entries);
}

export function tintMaterial(source) {
  const material = source.clone();
  material.color.setHex(0xffffff);
  if (material.map) {
    // Keep the authored paint texture's detail while using the roof colour sampled in the survey.
    material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
        '#include <map_fragment>\ndiffuseColor.rgb=vec3(.67+.33*max(max(diffuseColor.r,diffuseColor.g),diffuseColor.b));');
    };
    material.customProgramCacheKey = () => 'campus-vehicle-paint';
  }
  return material;
}

export class CampusParkedCars {
  constructor(survey, frame, templates, shadowShape, shadowMaterial) {
    this.group = new T.Group();
    this.templates = templates;
    this.tints = new Map();
    this.points = [];
    this.batches = [];
    for (const row of survey.groups.filter(r => r.kind === 'parked')) {
      for (const point of row.points) {
        const ordinal = this.points.length, [north, east] = survey.position(frame, point);
        const pose = new T.Matrix4().makeRotationY(Math.PI - row.heading);
        pose.setPosition(east, 0, -north);
        this.points.push({key: point.key, ordinal, north, east, pose, heading:row.heading, group:row.id,
          color: new T.Color(finish[point.paint]), model: representative[ordinal % representative.length]});
      }
    }
    this.buckets = [];
    for (const model of models) {
      const points = this.points.filter(p => p.model === model);
      const box = new T.Box3().setFromObject(templates.get(model + '_near'), true);
      const centre = box.getCenter(new T.Vector3()), size = box.getSize(new T.Vector3());
      for(const point of points)point.height=size.y;
      const toGround = new T.Matrix4().makeTranslation(-centre.x, -box.min.y, -centre.z);
      for (const level of ['near', 'far']) {
        const template = templates.get(model + '_' + level);
        template.updateMatrixWorld(true);
        const bucket = {level, points, parts: [], active: [],
          sourceIndex: new T.InstancedBufferAttribute(new Float32Array(points.length), 1)};
        this.buckets.push(bucket);
        template.traverse(part => {
          if (!part.isMesh) return;
          const paint = /^paint(?:$|_body)/i.test(part.material.name);
          if (paint && !this.tints.has(part.material)) this.tints.set(part.material, tintMaterial(part.material));
          const material = paint ? this.tints.get(part.material) : part.material;
          part.geometry.setAttribute('surveyIndex', bucket.sourceIndex);
          const mesh = new T.InstancedMesh(part.geometry, material, points.length);
          mesh.castShadow = !material.transparent || material.alphaTest > 0 || material.opacity >= .98;
          mesh.receiveShadow = true;
          const local = new T.Matrix4().multiplyMatrices(toGround, part.matrixWorld);
          this.addPart(bucket, mesh, local, paint);
        });
        const contact = new T.InstancedMesh(shadowShape, shadowMaterial, points.length);
        const patch = new T.Matrix4().makeScale(size.x * 1.04, 1, size.z * 1.06).setPosition(0, .004, 0);
        this.addPart(bucket, contact, patch, false);
      }
    }
  }

  addPart(bucket, mesh, local, paint) {
    mesh.count = 0;
    mesh.visible = false;
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    bucket.parts.push({mesh, local, paint});
    this.batches.push(mesh);
    this.group.add(mesh);
  }

  // One car of every model at both levels of detail, stood at `pose`, for the reality view's warm-up. The caller
  // draws once and calls the function returned: the car park is then laid out afresh by the next update.
  warm(pose) {
    const transform = new T.Matrix4(), white = new T.Color(0xffffff), shown = this.group.visible;
    this.warming = true;
    this.group.visible = true;
    for (const bucket of this.buckets) {
      for (const {mesh, local, paint} of bucket.parts) {
        mesh.count = 1;
        mesh.visible = true;
        mesh.frustumCulled = false;
        mesh.setMatrixAt(0, transform.multiplyMatrices(pose, local));
        if (paint) mesh.setColorAt(0, white);
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
    return () => {
      for (const bucket of this.buckets) {
        bucket.active = [];
        for (const {mesh} of bucket.parts) {
          mesh.count = 0;
          mesh.visible = false;
          mesh.frustumCulled = true;
        }
      }
      this.group.visible = shown;
      this.revision = undefined;
      this.warming = false;
    };
  }

  update(tiles, north, east, height) {
    if (this.warming) return false;
    if (this.revision === tiles.parkingRevision &&
        Math.hypot(north - this.north, east - this.east, height - this.height) < 1) return false;
    this.revision = tiles.parkingRevision;
    this.north = north;
    this.east = east;
    this.height = height;
    const transform = new T.Matrix4();
    let changed = false;
    for (const bucket of this.buckets) {
      const active = bucket.points.filter(p => tiles.visibleParking.has(p.key) &&
        (Math.hypot(p.north - north, p.east - east, height) < 16) === (bucket.level === 'near'));
      if (active.length === bucket.active.length && active.every((p, i) => p === bucket.active[i])) continue;
      changed = true;
      bucket.active = active;
      active.forEach((p, i) => bucket.sourceIndex.setX(i, p.ordinal));
      bucket.sourceIndex.needsUpdate = true;
      for (const {mesh, local, paint} of bucket.parts) {
        mesh.count = active.length;
        mesh.visible = active.length > 0;
        active.forEach((p, i) => {
          mesh.setMatrixAt(i, transform.multiplyMatrices(p.pose, local));
          if (paint) mesh.setColorAt(i, p.color);
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        if (mesh.visible) mesh.computeBoundingSphere();
      }
    }
    return changed;
  }

  dispose() {
    this.group.removeFromParent();
    for (const batch of this.batches) batch.dispose();
    for (const material of this.tints.values()) material.dispose();
  }
}

import {
  BoxGeometry, Color, CylinderGeometry, DirectionalLight, HemisphereLight, InstancedMesh,
  Matrix4, MeshPhysicalMaterial, Object3D, OrthographicCamera, Scene, SphereGeometry,
  TorusGeometry, WebGLRenderer,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { type Shape, building } from "./buildings";
import { type Plan3D, pixelRatio } from "./plan";

/** Fixed orthographic projection: the same pixel anchors work for touch, keyboard and WebGL. */
export function makeRenderer(host: HTMLDivElement, onFailure: () => void) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("webgl2", { alpha: true, antialias: true, powerPreference: "low-power" });
  if (!context) throw new Error("WebGL2 unavailable");
  const renderer = new WebGLRenderer({ canvas, context, alpha: true });
  canvas.className = "size-full";
  canvas.addEventListener("webglcontextlost", onFailure);
  host.append(canvas);

  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, 1, 2000);
  camera.position.z = 1000;
  const key = new DirectionalLight(0xfffdfb, 2.35);
  key.position.set(-4, 7, 4);
  const rim = new DirectionalLight(0xc2dfff, 1.45);
  rim.position.set(4, 3, -4);
  scene.add(new HemisphereLight(0xffffff, 0xb5c9ec, 1.6), key, rim);
  const material = new MeshPhysicalMaterial({ roughness: 0.38, clearcoat: 0.32, clearcoatRoughness: 0.27 });
  const forms = {
    block: new RoundedBoxGeometry(1, 1, 1, 1, 0.09),
    trim: new BoxGeometry(),
    peg: new CylinderGeometry(0.5, 0.5, 1, 12),
    drum: new CylinderGeometry(0.5, 0.5, 1, 28),
    dome: new SphereGeometry(0.5, 28, 10, 0, Math.PI * 2, 0, Math.PI / 2),
    slope: new CylinderGeometry(0.5, 0.5, 1, 3).rotateX(-Math.PI / 2).center().scale(2 / Math.sqrt(3), 4 / 3, 1),
    ring: new TorusGeometry(1, 0.082, 6, 32),
  };
  const batches: InstancedMesh[] = [];
  function clear() {
    for (const batch of batches) {
      scene.remove(batch);
      batch.dispose();
    }
    batches.length = 0;
  }

  // Collect identical primitives across all the buildings: a single InstancedMesh for ALL pegs, six other shapes at most.
  function compose({ sites, width, height, coding }: Plan3D) {
    const porcelain = new Color(0xf8fafc);
    const instances = new Map<Shape, { transform: Matrix4; tint: number }[]>();
    const root = new Object3D();
    const part = new Object3D();
    root.rotation.set(Math.asin(1 / Math.sqrt(3)), -Math.PI / 4, 0);
    for (const site of sites) {
      root.position.set(site.x - width / 2, height / 2 - site.y, 0);
      root.scale.setScalar(site.diameter / (100 * Math.SQRT2));
      root.updateMatrix();
      building(site, (shape, tint, x, y, z, w, h, d, rx = 0, ry = 0, rz = 0) => {
        part.position.set(x, y, z);
        part.scale.set(w, h, d);
        part.rotation.set(rx, ry, rz);
        part.updateMatrix();
        if (!instances.has(shape)) instances.set(shape, []);
        const paint = coding && !site.factory ? new Color(tint).lerp(porcelain, 0.78).getHex() : tint;
        instances.get(shape)!.push({ transform: new Matrix4().multiplyMatrices(root.matrix, part.matrix), tint: paint });
      });
    }
    for (const [shape, parts] of instances) {
      const batch = new InstancedMesh(forms[shape], material, parts.length);
      batch.frustumCulled = false;
      parts.forEach(({ transform, tint }, i) => {
        batch.setMatrixAt(i, transform);
        batch.setColorAt(i, new Color(tint));
      });
      batches.push(batch);
      scene.add(batch);
    }
  }

  let previous = "";
  return {
    draw(plan: Plan3D) {
      const { width, height, sites } = plan;
      const ratio = pixelRatio(width, height, window.devicePixelRatio);
      // Age labels, selection, polling the same snapshot and route motion cost no GPU redraws.
      const key = JSON.stringify([width, height, ratio, plan.coding, sites.map((s) =>
        [s.node.id, s.unit, s.x, s.y, s.diameter, s.active, s.state, s.pegs])]);
      if (previous === key) return;
      clear();
      compose(plan);
      camera.left = -width / 2;
      camera.right = width / 2;
      camera.top = height / 2;
      camera.bottom = -height / 2;
      camera.updateProjectionMatrix();
      const w = Math.floor(width * ratio), h = Math.floor(height * ratio);
      if (canvas.width !== w || canvas.height !== h) renderer.setSize(w, h, false);
      renderer.render(scene, camera);
      previous = key;
    },
    dispose() {
      canvas.removeEventListener("webglcontextlost", onFailure);
      canvas.remove();
      clear();
      for (const shape of Object.values(forms)) shape.dispose();
      material.dispose();
      renderer.dispose();
      if (!context.isContextLost()) renderer.forceContextLoss();
    },
  };
}

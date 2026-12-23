// Lumière de la boutique : une « photo à 360° » d'une pièce éclairée (murs clairs, rampes LED, masses des meubles)
// donne la lumière ambiante et les reflets ; à l'arrêt, les creux et les dessous d'étagère sont assombris.
import * as THREE from "three";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";

/** Environnement de la pièce ; `colors` : couleurs de quelques meubles, pour des reflets plausibles sur le sol. */
export function shopLight(renderer: THREE.WebGLRenderer, colors: string[], floor: string, size: number): THREE.WebGLRenderTarget {
  const room = new THREE.Scene();
  const box = new THREE.BoxGeometry(1, 1, 1);
  const mats: THREE.Material[] = [];
  const add = (color: string, strength: number, p: [number, number, number], s: [number, number, number], side: THREE.Side = THREE.FrontSide) => {
    const m = new THREE.MeshBasicMaterial({ color, side });
    m.color.multiplyScalar(strength);
    mats.push(m);
    const o = new THREE.Mesh(box, m);
    o.position.set(...p);
    o.scale.set(...s);
    room.add(o);
  };
  // Murs et plafond, sol, puis rampes de lumière.
  add("#f3f1ec", 1.02, [0, 1.7, 0], [16, 3.6, 13], THREE.BackSide);
  add(floor, 0.62, [0, -0.08, 0], [15.8, 0.05, 12.8]);
  add("#ffffff", 0.98, [0, 3.46, 0], [15.8, 0.04, 12.8]);
  for (const x of [-4.8, -1.6, 1.6, 4.8]) add("#fffaf0", 7, [x, 3.4, 0], [0.24, 0.05, 10.5]);
  // Façade vitrée : lumière du jour.
  add("#eaf3ff", 3.2, [0, 1.6, 6.4], [7, 2.3, 0.04]);
  const list = colors.length ? colors : ["#94a3b8"];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.35;
    add(list[i % list.length], 0.55, [Math.cos(a) * 5.4, 0.85, Math.sin(a) * 4.2], [1.5, 1.7, 0.8]);
  }
  const pm = new THREE.PMREMGenerator(renderer);
  const target = pm.fromScene(room, 0.03, 0.1, 40, { size, position: new THREE.Vector3(0, 1.3, 0) });
  pm.dispose();
  mats.forEach((m) => m.dispose());
  box.dispose();
  return target;
}

/** Rendu soigné à l'arrêt : anticrénelage, creux assombris (jonctions, dessous d'étagère), couleurs finales. */
export class StillRender {
  private target: THREE.WebGLRenderTarget;
  private mix: THREE.WebGLRenderTarget;
  private ao: GTAOPass;
  private out = new OutputPass();

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
  ) {
    const s = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.target = new THREE.WebGLRenderTarget(s.x, s.y, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(s.x, s.y) });
    this.mix = new THREE.WebGLRenderTarget(s.x, s.y, { type: THREE.HalfFloatType, depthBuffer: false });
    this.ao = new GTAOPass(scene, camera, s.x, s.y, { depthTexture: this.target.depthTexture! });
    this.ao.updateGtaoMaterial({ radius: 0.22, distanceExponent: 1.4, thickness: 1, scale: 1.25, samples: 12, screenSpaceRadius: false });
    this.ao.updatePdMaterial({ radius: 6, rings: 2, samples: 12, lumaPhi: 10, depthPhi: 2, normalPhi: 3 });
    this.ao.renderToScreen = false;
    this.out.renderToScreen = true;
  }

  /** `strength` : 0 à 1 (apparition douce). */
  render(strength: number) {
    const r = this.renderer;
    const s = r.getDrawingBufferSize(new THREE.Vector2());
    if (s.x !== this.target.width || s.y !== this.target.height) {
      this.target.setSize(s.x, s.y);
      this.mix.setSize(s.x, s.y);
      this.ao.setSize(s.x, s.y);
    }
    this.ao.blendIntensity = 0.95 * strength;
    r.setRenderTarget(this.target);
    r.render(this.scene, this.camera);
    this.ao.render(r, this.mix, this.target, 0, false);
    this.out.render(r, this.mix, this.mix, 0, false);
    r.setRenderTarget(null);
  }

  dispose() {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    this.mix.dispose();
    this.ao.dispose();
    this.out.dispose();
  }
}

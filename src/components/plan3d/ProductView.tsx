// Aperçu d'un article en 3D (fiche produit, écran « Préparer les produits ») : il tourne deux fois sur lui-même puis
// s'arrête de trois quarts ; le doigt ou la souris le fait tourner. Même forme et même lumière que dans les rayons.
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Shape3d } from "../../types";
import { articleMesh, disposeMesh, makeArticle, photoCutout, tiltOf, type Article, type ArticleSource, type PhotoState } from "./article";
import { shopLight } from "./light";

/** Ce que l'aperçu a compris de l'article. */
export interface ArticleReport {
  photo: PhotoState;
  shape: Shape3d;
  /** Hauteur, en centimètres. */
  cm: number;
}

const REST = -0.5;

class Turntable {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(26, 1, 0.01, 30);
  private pivot = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private env: THREE.WebGLRenderTarget;
  private shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private raf = 0;
  private last = 0;
  private left = 0;
  private drag: { id: number; x: number } | null = null;
  readonly canvas: HTMLCanvasElement;

  constructor(private box: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.env = shopLight(this.renderer, [], "#dcd8d0", 128);
    this.scene.environment = this.env.texture;
    this.scene.environmentIntensity = 0.95;
    const sun = new THREE.DirectionalLight("#fff8ee", 1.2);
    sun.position.set(1.2, 2.4, 2);
    this.scene.add(sun, this.pivot);
    // Ombre douce au sol.
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    const r = g.createRadialGradient(32, 32, 4, 32, 32, 32);
    r.addColorStop(0, "rgba(15,23,42,0.42)");
    r.addColorStop(0.55, "rgba(15,23,42,0.16)");
    r.addColorStop(1, "rgba(15,23,42,0)");
    g.fillStyle = r;
    g.fillRect(0, 0, 64, 64);
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
    this.pivot.add(this.shadow);
    this.canvas = this.renderer.domElement;
    this.canvas.className = "product-view-canvas";
    box.appendChild(this.canvas);
    this.canvas.addEventListener("pointerdown", this.down);
    this.canvas.addEventListener("pointermove", this.move);
    this.canvas.addEventListener("pointerup", this.up);
    this.canvas.addEventListener("pointercancel", this.up);
    this.resize();
  }

  resize() {
    const w = Math.max(40, this.box.clientWidth);
    const h = Math.max(40, this.box.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.draw();
  }

  /** `turn` : l'article fait deux tours (nouvelle photo ou nouvelle forme). */
  show(a: Article, turn: boolean) {
    this.clear();
    const mesh = articleMesh(a);
    mesh.position.y = a.h / 2;
    this.mesh = mesh;
    this.pivot.add(mesh);
    this.shadow.scale.set(a.w * 1.5, 1, Math.max(a.d, a.w * 0.25) * 1.7);
    const wide = Math.hypot(a.w, a.d);
    const size = Math.max(a.h, wide / Math.min(1.4, this.camera.aspect));
    const target = new THREE.Vector3(0, a.h * 0.48, 0);
    this.camera.position.copy(target).add(new THREE.Vector3(0, 0.26 + Math.tan(tiltOf(a)) * 0.75, 1).normalize().multiplyScalar(size * 2.55 + a.d / 2));
    this.camera.near = size * 0.05;
    this.camera.far = size * 12;
    this.camera.lookAt(target);
    this.camera.updateProjectionMatrix();
    this.pivot.rotation.y = REST;
    let still = false;
    try {
      still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      // Préférence inconnue : l'article tourne.
    }
    this.left = turn && !still ? Math.PI * 4 : 0;
    this.last = 0;
    if (this.left) this.spin();
    else this.draw();
  }

  private spin() {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame((t) => {
      const dt = this.last ? Math.min(0.1, (t - this.last) / 1000) : 0;
      this.last = t;
      // Ralentit avant de s'arrêter à sa place.
      const step = Math.min(this.left, dt * Math.min(1.5, 0.12 + this.left * 1.2));
      this.left -= step;
      this.pivot.rotation.y += step;
      if (this.left < 0.002) this.left = 0;
      this.draw();
      if (this.left > 0) this.spin();
    });
  }

  private draw() {
    this.renderer.render(this.scene, this.camera);
  }

  private down = (e: PointerEvent) => {
    this.drag = { id: e.pointerId, x: e.clientX };
    this.left = 0;
    this.canvas.setPointerCapture(e.pointerId);
  };

  private move = (e: PointerEvent) => {
    if (!this.drag || this.drag.id !== e.pointerId) return;
    this.pivot.rotation.y += (e.clientX - this.drag.x) * 0.012;
    this.drag.x = e.clientX;
    this.draw();
  };

  private up = () => {
    this.drag = null;
  };

  private clear() {
    cancelAnimationFrame(this.raf);
    if (!this.mesh) return;
    this.pivot.remove(this.mesh);
    disposeMesh(this.mesh);
    this.mesh = null;
  }

  dispose() {
    this.clear();
    this.shadow.geometry.dispose();
    this.shadow.material.map?.dispose();
    this.shadow.material.dispose();
    this.env.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
}

export default function ProductView({ info, imageId, height = 190, onArticle }: { info: ArticleSource; imageId: number | null; height?: number; onArticle?: (r: ArticleReport) => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const table = useRef<Turntable | null>(null);
  const report = useRef(onArticle);
  report.current = onArticle;
  const shown = useRef("");
  const key = JSON.stringify([info.name, info.category, info.parent_category, info.sugu_code, info.shape, info.height_cm, info.color]);
  const source = useMemo(() => info, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    try {
      table.current = new Turntable(box);
    } catch {
      // Carte graphique refusée : la fiche reste utilisable, sans aperçu.
      return;
    }
    shown.current = "";
    const resize = () => table.current?.resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      table.current?.dispose();
      table.current = null;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    // Le nom change à chaque lettre tapée : on attend une courte pause.
    const t = setTimeout(async () => {
      const cut = imageId ? await photoCutout(imageId, 512) : null;
      if (!alive) return;
      const a = makeArticle(source, cut, 320);
      // Une photo qui ne s'ouvre pas est à reprendre, pas absente.
      const photo: PhotoState = imageId && !cut ? "redo" : a.photo;
      const look = `${imageId}|${a.shape}`;
      table.current?.show(a, look !== shown.current);
      shown.current = look;
      report.current?.({ photo, shape: a.shape, cm: Math.round(a.h * 1000) / 10 });
    }, shown.current ? 350 : 0);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [source, imageId]);

  return <div ref={boxRef} className="product-view" style={{ height }} />;
}

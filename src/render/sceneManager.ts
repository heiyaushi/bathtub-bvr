import * as THREE from 'three';
import { getActiveMapModule } from '../mods/registry';

export class SceneManager {
  public renderer: THREE.WebGLRenderer;
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  private skyDome!: THREE.Mesh;
  private mapRoot: THREE.Object3D | null = null;
  private ecoMode = false;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'default',
      logarithmicDepthBuffer: true, // Zero Z-fighting across 2m..190km!
    });
    this.renderer.shadowMap.enabled = false; // Zero shadow map GPU cost for thin laptops
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      2.0,
      260000
    );

    this.rebuildMap();
    this.resize();
  }

  private disposeObjectTree(root: THREE.Object3D): void {
    const disposedMats = new Set<THREE.Material>();
    const disposedGeos = new Set<THREE.BufferGeometry>();
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).geometry) {
        const geo = (obj as THREE.Mesh).geometry;
        if (!disposedGeos.has(geo)) {
          disposedGeos.add(geo);
          geo.dispose();
        }
      }
      const mat = (obj as THREE.Mesh).material;
      if (Array.isArray(mat)) {
        for (const m of mat) {
          if (!disposedMats.has(m)) {
            disposedMats.add(m);
            m.dispose();
          }
        }
      } else if (mat && !disposedMats.has(mat)) {
        disposedMats.add(mat);
        mat.dispose();
      }
    });
  }

  public rebuildMap(): void {
    if (this.mapRoot) {
      this.scene.remove(this.mapRoot);
      this.disposeObjectTree(this.mapRoot);
      this.mapRoot = null;
    }
    const existingChildren = new Set(this.scene.children);
    const built = getActiveMapModule().buildScene(this.scene);
    this.skyDome = built.skyDome;
    if (built.root) {
      this.mapRoot = built.root;
    } else {
      // Fallback grouping if an external map module didn't return `root`
      const group = new THREE.Group();
      for (const child of [...this.scene.children]) {
        if (!existingChildren.has(child)) {
          group.add(child);
        }
      }
      this.scene.add(group);
      this.mapRoot = group;
    }
  }

  public setEcoMode(eco: boolean): void {
    this.ecoMode = eco;
    this.resize();
  }

  public resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const maxDpr = this.ecoMode ? 1.0 : 1.5;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  public render(): void {
    // Keep sky dome locked to camera position so far clipping plane NEVER slices it!
    if (this.skyDome) {
      this.skyDome.position.copy(this.camera.position);
    }
    this.renderer.render(this.scene, this.camera);
  }
}

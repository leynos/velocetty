/** @file Supply deliberately incorrect digests to prove the atlas test detects stale or miscropped evidence. */
import {digest} from '../replay/digest';
import type {CropDigest} from '../replay/atlas-capture';

/** Example: atlasControlDigest('stale') reuses the first crop digest to exercise the guard. */
export function atlasControlDigest(control: string): CropDigest {
  switch (control) {
    case 'constant': {
      return () => digest(Buffer.from('constant'));
    }
    case 'whole': {
      return (_crop, frame) => digest(frame);
    }
    case 'stale': {
      let previous: string | undefined;
      return (crop) => {
        if (previous) return previous;
        previous = digest(crop);
        return previous;
      };
    }
    default: {
      throw new Error(`Unknown atlas digest control ${control}`);
    }
  }
}

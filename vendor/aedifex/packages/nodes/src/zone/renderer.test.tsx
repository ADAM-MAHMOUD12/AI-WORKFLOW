import { expect, spyOn, test } from 'bun:test'
import { containsPoint, sceneRegistry, ZoneNode } from '@aedifex/core'
import { useViewer } from '@aedifex/viewer'
import { act, create } from '@react-three/test-renderer'
import { DoubleSide, type Mesh, Raycaster, Vector3 } from 'three'
import { ZoneRenderer } from './renderer'

test('1000 hidden rooms allocate no visuals; toggling creates and disposes zone geometry', async () => {
  const previous = useViewer.getState()
  const zone = ZoneNode.parse({
    id: 'zone_visible',
    name: 'Hall',
    polygon: [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ],
    holes: [
      [
        [3, 3],
        [7, 3],
        [7, 7],
        [3, 7],
      ],
    ],
  })
  useViewer.setState({ showZones: false })
  const renderer = await create(
    <group>
      {Array.from({ length: 1000 }, (_, i) => (
        <ZoneRenderer key={i} node={{ ...zone, id: `zone_${i}` }} />
      ))}
    </group>,
  )
  try {
    for (let i = 0; i < 1000; i++)
      expect(sceneRegistry.nodes.get(`zone_${i}`)!.children).toHaveLength(0)
    await renderer.update(<ZoneRenderer node={zone} />)
    await act(async () => useViewer.setState({ showZones: true }))
    const root = sceneRegistry.nodes.get(zone.id)!
    const floor = root.getObjectByName('floor') as Mesh
    const borders = root.getObjectByName('walls') as Mesh
    expect(floor).toBeDefined()
    expect(root.children[0]?.userData.labelPosition).toHaveLength(3)
    expect(containsPoint([{ outer: zone.polygon, holes: zone.holes }], [
      root.children[0]!.userData.labelPosition[0],
      root.children[0]!.userData.labelPosition[2],
    ])).toBe(true)
    floor.updateWorldMatrix(true, false)
    const ray = new Raycaster(new Vector3(5, 10, 5), new Vector3(0, -1, 0))
    ray.layers.mask = floor.layers.mask
    expect(ray.intersectObject(floor)).toHaveLength(0)
    ray.ray.origin.set(1, 10, 1)
    expect(ray.intersectObject(floor).length).toBeGreaterThan(0)
    const material = Array.isArray(floor.material) ? floor.material[0]! : floor.material
    expect(material.side).toBe(DoubleSide)
    const disposeMaterial = spyOn(material, 'dispose')
    const disposeBorders = spyOn(borders.geometry, 'dispose')
    await act(async () => useViewer.setState({ showZones: false }))
    expect(root.children).toHaveLength(0)
    expect(disposeMaterial).toHaveBeenCalled()
    expect(disposeBorders).toHaveBeenCalled()
  } finally {
    await renderer.unmount()
    useViewer.setState(previous, true)
  }
})

'use client'

import {
  polygonInteriorPoint,
  useLiveNodeOverrides,
  useRegistry,
  useScene,
  type ZoneFloorScript,
  type ZoneNode,
} from '@aedifex/core'
import {
  createZoneShape,
  createZoneWallGeometry,
  useNodeEvents,
  useViewer,
  ZONE_LAYER,
} from '@aedifex/viewer'
import { useEffect, useMemo, useRef, useState } from 'react'
import { CanvasTexture, Color, DoubleSide, type Group, SpriteMaterial } from 'three'
import { color, float, uniform, uv } from 'three/tsl'
import { MeshBasicNodeMaterial } from 'three/webgpu'
import { FinishScriptModel } from '../shared/finish-script-model'
import { owningUnitForZone } from './unit-membership'

const Y_OFFSET = 0.01

/**
 * Creates a gradient material for zone walls using TSL
 * Gradient goes from zone color at bottom to transparent at top
 */
const createWallGradientMaterial = (zoneColor: string) => {
  const baseColor = color(new Color(zoneColor))

  // Use UV y coordinate for vertical gradient (0 at bottom, 1 at top)
  const gradientT = uv().y

  const opacity = uniform(0)
  // Fade opacity from 0.6 at bottom to 0 at top
  const finalOpacity = float(0.6).mul(float(1).sub(gradientT)).mul(opacity)

  return new MeshBasicNodeMaterial({
    transparent: true,
    colorNode: baseColor,
    opacityNode: finalOpacity,
    side: DoubleSide,
    depthWrite: true,
    depthTest: false,
    userData: {
      uOpacity: opacity,
    },
  })
}

/**
 * Creates a floor material for zones using TSL
 */
const createFloorMaterial = (zoneColor: string) => {
  const baseColor = color(new Color(zoneColor))
  const opacity = uniform(0)
  return new MeshBasicNodeMaterial({
    transparent: true,
    colorNode: baseColor,
    opacityNode: float(0.25).mul(opacity),
    side: DoubleSide,
    depthWrite: false,
    depthTest: false,
    userData: { uOpacity: opacity },
  })
}

export const ZoneRenderer = ({ node }: { node: ZoneNode }) => {
  const ref = useRef<Group>(null!)
  useRegistry(node.id, 'zone', ref)
  const showZones = useViewer((state) => state.showZones)
  const script = node.floor?.script
  return (
    <group ref={ref} visible={node.visible !== false}>
      {showZones ? <ZoneVisuals node={node} /> : null}
      {script ? <FloorScriptModel node={node} script={script} /> : null}
    </group>
  )
}

/** Over the floor plate's top, so the plate's own finish never shows through the boards. */
const FLOOR_SCRIPT_LIFT = 0.001

/** The room's floor finish its script built, in the level's frame, just over the plate. */
function FloorScriptModel({ node, script }: { node: ZoneNode; script: ZoneFloorScript }) {
  return (
    <group position-y={FLOOR_SCRIPT_LIFT}>
      <FinishScriptModel ownerId={node.id} parentId={node.parentId} script={script} />
    </group>
  )
}

function ZoneVisuals({ node }: { node: ZoneNode }) {
  // Group-transform drags publish a translated/rotated polygon to
  // `useLiveNodeOverrides`; merge it so the zone previews live instead of
  // snapping only on commit (slab/ceiling get this via their systems'
  // `getEffectiveNode`). Per-node subscription — unrelated overrides don't
  // re-render this zone.
  const live = useLiveNodeOverrides((s) => s.overrides.get(node.id))
  const polygon = (live?.polygon as ZoneNode['polygon'] | undefined) ?? node.polygon
  const holes = (live?.holes as ZoneNode['holes'] | undefined) ?? node.holes

  // The selector returns the unit node itself, so only edits to that unit
  // or its membership re-render this zone.
  const unit = useScene((s) => owningUnitForZone(node, (id) => s.nodes[id]))
  const tintColor = unit?.color ?? node.color

  const floorShape = useMemo(
    () => (polygon.length >= 3 ? createZoneShape({ polygon, holes }) : null),
    [polygon, holes],
  )
  const wallGeometry = useMemo(
    () => (polygon.length >= 3 ? createZoneWallGeometry({ polygon, holes }) : null),
    [polygon, holes],
  )
  const centroid = useMemo(() => polygonInteriorPoint({ polygon, holes }), [polygon, holes])

  // Create materials
  const floorMaterial = useMemo(() => {
    if (!tintColor) return null
    return createFloorMaterial(tintColor)
  }, [tintColor])

  const wallMaterial = useMemo(() => {
    if (!node.color) return null
    return createWallGradientMaterial(node.color)
  }, [node.color])

  useEffect(() => () => wallGeometry?.dispose(), [wallGeometry])
  useEffect(() => () => floorMaterial?.dispose(), [floorMaterial])
  useEffect(() => () => wallMaterial?.dispose(), [wallMaterial])
  const handlers = useNodeEvents(node, 'zone')

  if (!(node && floorShape && wallGeometry && floorMaterial && wallMaterial)) {
    return null
  }

  return (
    <group {...handlers} userData={{ labelPosition: [centroid[0], 1, centroid[1]] }}>
      <ZoneNameLabel
        name={node.name}
        unitName={unit?.name}
        color={tintColor ?? node.color ?? '#333333'}
        position={[centroid[0], 1, centroid[1]]}
      />
      {/* Floor fill */}
      <mesh
        layers={ZONE_LAYER}
        material={floorMaterial}
        name="floor"
        position={[0, Y_OFFSET, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <shapeGeometry args={[floorShape]} />
      </mesh>

      {/* Wall borders with gradient */}
      <mesh geometry={wallGeometry} layers={ZONE_LAYER} material={wallMaterial} name="walls" />
    </group>
  )
}

function ZoneNameLabel({
  name,
  unitName,
  color,
  position,
}: {
  name: string
  unitName?: string
  color: string
  position: [number, number, number]
}) {
  const [label, setLabel] = useState<{ texture: CanvasTexture; width: number; height: number } | null>(null)

  useEffect(() => {
    if (typeof document === 'undefined') return
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) return

    const fontSize = 40
    const unitFontSize = 28
    context.font = `600 ${fontSize}px Arial, sans-serif`
    const titleWidth = context.measureText(name).width
    context.font = `500 ${unitFontSize}px Arial, sans-serif`
    const unitWidth = unitName ? context.measureText(unitName).width : 0
    const width = Math.ceil(Math.max(titleWidth, unitWidth) + 48)
    const height = unitName ? 116 : 76
    canvas.width = width * 2
    canvas.height = height * 2
    context.scale(2, 2)
    context.fillStyle = 'rgba(15, 23, 42, 0.9)'
    context.beginPath()
    context.roundRect(0, 0, width, height, 16)
    context.fill()
    context.direction = 'rtl'
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.font = `600 ${fontSize}px Arial, sans-serif`
    context.fillStyle = '#ffffff'
    context.fillText(name, width / 2, unitName ? 38 : height / 2, width - 24)
    if (unitName) {
      context.font = `500 ${unitFontSize}px Arial, sans-serif`
      context.fillStyle = color
      context.fillText(unitName, width / 2, 82, width - 24)
    }

    const texture = new CanvasTexture(canvas)
    texture.colorSpace = 'srgb'
    setLabel({ texture, width, height })
    return () => texture.dispose()
  }, [name, unitName, color])

  const material = useMemo(
    () => label ? new SpriteMaterial({ map: label.texture, transparent: true, depthTest: false, toneMapped: false }) : null,
    [label],
  )
  useEffect(() => () => material?.dispose(), [material])

  if (!label || !material) return null
  return (
    <sprite
      material={material}
      position={position}
      renderOrder={10}
      scale={[Math.max(0.7, label.width * 0.004), Math.max(0.28, label.height * 0.004), 1]}
    />
  )
}

export default ZoneRenderer

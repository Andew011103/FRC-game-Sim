Robot meshes drawn from team CAD (public/models/*.bin), made from each team's STEP file with tools/steptess.py and the settings here:

  py -I tools/steptess.py "<team>.step" public/models/<name>.bin tools/models/<name>.json

Settings: frame (robot x, y, z as CAD axes), origin (CAD mm under the middle of the frame, on the floor), skip (parts left out, by name),
proxy (wheels drawn as plain tyres), groups (parts that move, such as a turret or an intake, by name or as a path from the top such as 'top/part'; how each moves is set in src/render/robotModels.ts),
regions (solids moved from one group to another by where their middle is, in robot metres, for a moving piece drawn in the same CAD part as one that stays put),
and how coarse to make it (tolerance, maxSegments, minSolid, minHole, minFace, minCurved; always in mm).
For a STEP file in inches, such as Spartan Robotics' (971), unitScale is 25.4 (mm in each of its units).
Colors: ownColors false ignores the CAD's own colors, defaultColor is then what everything is drawn in,
and paint ([name, [r, g, b]]) colors parts by name whatever the CAD says.
MadTown Robotics' 2017 robot has no CAD to hand: its mesh is built from photos, out of tubes, plates and rollers, by
  node tools/models/madtown-robotics-2017.mjs
which writes public/models/madtown-robotics-2017.bin in the same format.
It draws the gear scoop round where the robot's file puts the gear holder, and prints the scoop's axle: after
moving the holder, rerun it and copy that axle into the scoop's entry in src/render/robotModels.ts.

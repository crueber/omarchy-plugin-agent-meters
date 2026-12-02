import QtQuick
import QtQuick.Shapes

// The Google Antigravity arch mark (24x24). Drawn as a vector so it stays crisp
// at bar sizes and takes the theme foreground, matching the other marks in this
// plugin.
Item {
  id: root

  property real markSize: 16
  property color color: "white"

  implicitWidth: Math.round(markSize)
  implicitHeight: markSize
  width: implicitWidth
  height: implicitHeight

  Shape {
    width: 24
    height: 24
    scale: root.markSize / 24
    transformOrigin: Item.TopLeft
    antialiasing: true

    ShapePath {
      fillColor: root.color
      strokeColor: "transparent"
      PathSvg {
        path: "M19.94 20.59c1.09.82 2.73.27 1.23-1.23C16.67 15 17.62 3 12.03 3S7.39 15 2.89 19.36c-1.64 1.64.14 2.05 1.23 1.23c4.23-2.86 3.95-7.91 7.91-7.91s3.68 5.05 7.91 7.91Z"
      }
    }
  }
}

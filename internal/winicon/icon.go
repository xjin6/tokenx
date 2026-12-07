// Package winicon provides one DPI-aware TokenX icon source for PE resources,
// the taskbar and tray. macOS Dock artwork is packaged independently.
package winicon

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"math"
	"sync"

	"github.com/xjin6/tokenx/assets"
)

var sourceOnce sync.Once
var source image.Image

// Render preserves the TokenX mark's aspect ratio on the full Windows rounded
// tile, with fractional edge coverage at small and non-integral DPI sizes.
func Render(size int) *image.NRGBA {
	sourceOnce.Do(func() { source, _ = png.Decode(bytes.NewReader(assets.Artwork)) })
	out := image.NewNRGBA(image.Rect(0, 0, size, size))
	if size <= 0 || source == nil {
		return out
	}
	bounds := source.Bounds()
	markWidth := .80
	markHeight := markWidth * float64(bounds.Dy()) / float64(bounds.Dx())
	const samples = 4
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			var red, green, blue, alpha float64
			for sy := 0; sy < samples; sy++ {
				for sx := 0; sx < samples; sx++ {
					px, py := (float64(x)+(float64(sx)+.5)/samples)/float64(size), (float64(y)+(float64(sy)+.5)/samples)/float64(size)
					qx, qy := math.Abs(px-.5)-.28, math.Abs(py-.5)-.28
					if math.Hypot(max(qx, 0), max(qy, 0))+min(max(qx, qy), 0)-.22 > 0 {
						continue
					}
					r, g, b := 255.0, 255.0, 255.0
					u, v := (px-(1-markWidth)/2)/markWidth, (py-(1-markHeight)/2)/markHeight
					if u >= 0 && u < 1 && v >= 0 && v < 1 {
						c := color.NRGBAModel.Convert(source.At(bounds.Min.X+min(bounds.Dx()-1, int(u*float64(bounds.Dx()))), bounds.Min.Y+min(bounds.Dy()-1, int(v*float64(bounds.Dy()))))).(color.NRGBA)
						a := float64(c.A) / 255
						r, g, b = 255*(1-a)+float64(c.R)*a, 255*(1-a)+float64(c.G)*a, 255*(1-a)+float64(c.B)*a
					}
					red += r
					green += g
					blue += b
					alpha++
				}
			}
			if alpha > 0 {
				out.SetNRGBA(x, y, color.NRGBA{uint8(math.Round(red / alpha)), uint8(math.Round(green / alpha)), uint8(math.Round(blue / alpha)), uint8(math.Round(alpha * 255 / (samples * samples)))})
			}
		}
	}
	return out
}

func PNG(size int) ([]byte, error) {
	var out bytes.Buffer
	err := png.Encode(&out, Render(size))
	return out.Bytes(), err
}
func ICO() ([]byte, error) {
	sizes := []int{16, 20, 24, 28, 32, 40, 48, 64, 96, 128, 256}
	out := make([]byte, 6+16*len(sizes))
	binary.LittleEndian.PutUint16(out[2:], 1)
	binary.LittleEndian.PutUint16(out[4:], uint16(len(sizes)))
	for i, size := range sizes {
		data, err := PNG(size)
		if err != nil {
			return nil, err
		}
		entry := out[6+i*16 : 6+(i+1)*16]
		entry[0], entry[1] = byte(size), byte(size)
		binary.LittleEndian.PutUint16(entry[4:], 1)
		binary.LittleEndian.PutUint16(entry[6:], 32)
		binary.LittleEndian.PutUint32(entry[8:], uint32(len(data)))
		binary.LittleEndian.PutUint32(entry[12:], uint32(len(out)))
		out = append(out, data...)
	}
	return out, nil
}

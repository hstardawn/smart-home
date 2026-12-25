package presentation

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/hstardawn/smart-home/backend/internal/control"
)

func importFurnitureHandler(svc *control.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 10<<20)
		var data []byte
		format := strings.ToLower(c.Query("format"))
		contentType := strings.ToLower(c.GetHeader("Content-Type"))
		if strings.HasPrefix(contentType, "multipart/form-data") {
			if err := c.Request.ParseMultipartForm(10 << 20); err != nil {
				bad(c, err)
				return
			}
			if format == "" {
				format = strings.ToLower(c.PostForm("format"))
			}
			if file, header, err := c.Request.FormFile("file"); err == nil {
				defer file.Close()
				data, err = io.ReadAll(io.LimitReader(file, 10<<20))
				if err != nil {
					bad(c, err)
					return
				}
				if format == "" {
					ext := strings.TrimPrefix(strings.ToLower(filepath.Ext(header.Filename)), ".")
					if ext == "json" || ext == "csv" {
						format = ext
					}
				}
			} else {
				data = []byte(c.PostForm("data"))
			}
		} else {
			var err error
			data, err = io.ReadAll(c.Request.Body)
			if err != nil {
				bad(c, err)
				return
			}
			if format == "" {
				switch {
				case bytes.Contains([]byte(contentType), []byte("csv")):
					format = "csv"
				case bytes.Contains([]byte(contentType), []byte("json")):
					format = "json"
				}
			}
		}
		if len(bytes.TrimSpace(data)) == 0 {
			bad(c, errors.New("导入内容为空"))
			return
		}
		items, err := svc.ImportFurniture(c.Request.Context(), format, data)
		if err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"imported": len(items), "count": len(items), "furniture": items})
	}
}

func exportFurnitureHandler(svc *control.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		format := strings.ToLower(c.DefaultQuery("format", "json"))
		data, contentType, err := svc.ExportFurniture(c.Request.Context(), format)
		if err != nil {
			respondError(c, err)
			return
		}
		c.Header("Content-Disposition", "attachment; filename=furniture."+format)
		c.Data(http.StatusOK, contentType, data)
	}
}

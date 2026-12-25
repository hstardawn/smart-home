package presentation

import (
	"errors"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/hstardawn/smart-home/backend/internal/control"
)

func dashboardSummaryHandler(svc *control.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		result, err := svc.DashboardSummary(c.Request.Context())
		respond(c, result, err)
	}
}

func activityHandler(svc *control.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		limit := 20
		if raw, exists := c.GetQuery("limit"); exists && strings.TrimSpace(raw) != "" {
			parsed, err := strconv.Atoi(strings.TrimSpace(raw))
			if err != nil || parsed <= 0 {
				bad(c, errors.New("limit 必须为正整数"))
				return
			}
			limit = parsed
		}
		if limit > 100 {
			limit = 100
		}
		result, err := svc.Activity(c.Request.Context(), limit)
		respond(c, result, err)
	}
}

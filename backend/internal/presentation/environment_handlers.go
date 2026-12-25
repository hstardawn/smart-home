package presentation

import (
	"encoding/json"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/control"
	"github.com/hstardawn/smart-home/backend/internal/model"
)

func registerEnvironmentRoutes(api *gin.RouterGroup, svc *control.Service, _ *auth.Service) {
	admin := auth.RequireRoles(auth.RoleAdmin)
	api.GET("/env/simulation", func(c *gin.Context) {
		c.JSON(http.StatusOK, svc.EnvironmentSimulationState())
	})
	api.PUT("/env/simulation", admin, func(c *gin.Context) {
		var patch control.EnvironmentSimulationPatch
		if err := c.ShouldBindJSON(&patch); err != nil {
			bad(c, err)
			return
		}
		state, err := svc.UpdateEnvironmentSimulation(patch)
		if err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, state)
	})
	api.GET("/env/latest", func(c *gin.Context) {
		result, err := svc.LatestEnvironment(c.Request.Context())
		if err == nil {
			user, _ := auth.UserFromContext(c.Request.Context())
			if user.Role == auth.RoleGuest {
				visible := make([]model.EnvironmentReadingDTO, 0, len(result))
				for _, reading := range result {
					if roomAllowed(user, reading.RoomID) {
						visible = append(visible, reading)
					}
				}
				result = visible
			}
		}
		respond(c, result, err)
	})
	api.PUT("/env/:roomId", admin, func(c *gin.Context) {
		var patch control.EnvironmentPatch
		if err := c.ShouldBindJSON(&patch); err != nil {
			bad(c, err)
			return
		}
		result, err := svc.UpdateEnvironment(c.Request.Context(), c.Param("roomId"), patch)
		respond(c, result, err)
	})
	api.POST("/env/evaluate", admin, func(c *gin.Context) {
		result, err := svc.EvaluateEnvironment(c.Request.Context())
		respond(c, result, err)
	})
	api.GET("/configs", func(c *gin.Context) {
		result, err := svc.GetConfig(c.Request.Context())
		respond(c, result, err)
	})
	api.PUT("/configs", admin, func(c *gin.Context) {
		var patch control.ConfigPatch
		if err := c.ShouldBindJSON(&patch); err != nil {
			bad(c, err)
			return
		}
		result, err := svc.UpdateConfig(c.Request.Context(), patch)
		respond(c, result, err)
	})
}

func registerAutomationRoutes(api *gin.RouterGroup, svc *control.Service, _ *auth.Service) {
	admin := auth.RequireRoles(auth.RoleAdmin)
	api.GET("/automations", admin, func(c *gin.Context) {
		result, err := svc.ListAutomations(c.Request.Context())
		respond(c, result, err)
	})
	api.POST("/automations", admin, func(c *gin.Context) {
		registerAutomationCreate(c, svc)
	})
	api.PUT("/automations/:id", admin, func(c *gin.Context) {
		id, ok := parseUint(c, "id")
		if !ok {
			return
		}
		var raw map[string]json.RawMessage
		if err := c.ShouldBindJSON(&raw); err != nil {
			bad(c, err)
			return
		}
		patch, err := decodeAutomationPatch(raw)
		if err != nil {
			bad(c, err)
			return
		}
		result, err := svc.PatchAutomation(c.Request.Context(), id, patch)
		respond(c, result, err)
	})
	api.DELETE("/automations/:id", admin, func(c *gin.Context) {
		id, ok := parseUint(c, "id")
		if !ok {
			return
		}
		if err := svc.DeleteAutomation(c.Request.Context(), id); err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"deleted": true})
	})
}

package presentation

import (
	"errors"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/control"
	"github.com/hstardawn/smart-home/backend/internal/model"
)

func registerSceneRoutes(api *gin.RouterGroup, svc *control.Service, _ *auth.Service) {
	admin := auth.RequireRoles(auth.RoleAdmin)
	staff := auth.RequireRoles(auth.RoleAdmin, auth.RoleMember)
	api.GET("/scenes", staff, func(c *gin.Context) {
		result, err := svc.ListScenes(c.Request.Context())
		respond(c, result, err)
	})
	api.POST("/scenes", admin, func(c *gin.Context) {
		var dto model.SceneDTO
		if err := c.ShouldBindJSON(&dto); err != nil {
			bad(c, err)
			return
		}
		if dto.ID == "" {
			dto.ID = dto.SceneID
		}
		result, err := svc.CreateScene(c.Request.Context(), dto)
		if err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusCreated, result)
	})
	api.PUT("/scenes/:id", admin, func(c *gin.Context) {
		var dto model.SceneDTO
		if err := c.ShouldBindJSON(&dto); err != nil {
			bad(c, err)
			return
		}
		result, err := svc.UpdateScene(c.Request.Context(), c.Param("id"), dto)
		respond(c, result, err)
	})
	api.DELETE("/scenes/:id", admin, func(c *gin.Context) {
		if err := svc.DeleteScene(c.Request.Context(), c.Param("id")); err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"deleted": true})
	})
	trigger := func(c *gin.Context) {
		var env control.SceneEnvironment
		if err := c.ShouldBindJSON(&env); err != nil && !errors.Is(err, io.EOF) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "环境参数无效"})
			return
		}
		result, err := svc.ActivateScene(c.Request.Context(), c.Param("id"), &env)
		if err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, result)
	}
	api.POST("/scenes/:id/trigger", staff, trigger)
	api.POST("/scenes/:id/activate", staff, trigger)
	api.GET("/scene-executions/:id", staff, func(c *gin.Context) {
		id, ok := parseUint(c, "id")
		if !ok {
			return
		}
		result, err := svc.GetSceneExecution(c.Request.Context(), id)
		respond(c, result, err)
	})
}

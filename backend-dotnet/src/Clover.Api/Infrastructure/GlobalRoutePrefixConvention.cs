using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ApplicationModels;

namespace Clover.Api.Infrastructure;

/// <summary>
/// Applies a global route prefix to every controller so they resolve under <c>/api/v1</c>
/// (the NestJS <c>app.setGlobalPrefix('api/v1')</c> equivalent) while controllers keep clean
/// relative routes like <c>[Route("lottery")]</c>.
/// </summary>
public sealed class GlobalRoutePrefixConvention(string prefix) : IApplicationModelConvention
{
    private readonly AttributeRouteModel _prefix = new(new RouteAttribute(prefix));

    public void Apply(ApplicationModel application)
    {
        foreach (var controller in application.Controllers)
        {
            foreach (var selector in controller.Selectors)
            {
                selector.AttributeRouteModel = selector.AttributeRouteModel is null
                    ? _prefix
                    : AttributeRouteModel.CombineAttributeRouteModel(_prefix, selector.AttributeRouteModel);
            }
        }
    }
}

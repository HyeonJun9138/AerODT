"""The example day with the flight models and one thread for all of them: the steps then wait for each other, and nothing else changes."""
PHYSICAL = True
MINUTES = 4


def given(arguments):
    from server.web_dashboard.resource_budget import resource_budgets
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    budgets = {**resource_budgets({}), 'scenario_physics_workers': 1, 'scenario_physics_fast_workers': 0}
    arguments['pilots'] = ScenarioPilots.for_operating_day(arguments['pilots'].library, budgets, arguments['pilots'].policy)
    return arguments
